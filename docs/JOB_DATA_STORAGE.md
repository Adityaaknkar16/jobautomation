# JobPilot Job Data Storage Architecture

Normalized, deduplicated, cost-efficient MongoDB Atlas design separating public job postings from private encrypted user data.

## 1. Public vs. Private Separation
1. **Shared Public Data (`jobs`, `job_versions`, `companies`, `discovery_runs`, `raw_payloads`, `ingest_errors`)**:
   - Unencrypted for cross-user deduplication, text search, matching, and free-tier Atlas storage efficiency.
   - Contains **zero** user IDs, tokens, or personal notes.
   - Written exclusively by `saveJob()` / `saveJobsBatch()` (`server/src/services/storage/saveJobService.js`).
   - API responses sanitize `sources` internals (`sourceJobId`, `url`, `adapterVersion`) and `raw_payloads`.
2. **Private Per-User Data (`user_jobs`, `manual_jobs`, `tracker_jobs`)**:
   - Scoped strictly by `userId` in `server/src/services/storage/userJobRepository.js`.
   - Sensitive fields (`notesEncrypted`, `snapshotEncrypted`, `resumeNoteEncrypted`, `appliedAnswersEncrypted`, `contactNotesEncrypted`, and `manual_jobs` URL/description/notes) are encrypted at rest using per-user DEKs in `{ v, iv, tag, ct }` AES-256-GCM envelopes.
   - Decrypted only on the server for the owning authenticated user.

## 2. Collections & Schemas (`schemaVersion: 1`, `strict: true`)

| Collection | Purpose | Key Fields & Constraints |
|---|---|---|
| `jobs` (`PublicJob`) | Shared public job records | `fingerprint` (SHA-256 of company+title+location), `canonicalUrl`, `applyUrl`, `locations[]` (`country` ISO-2, normalized cities), numeric `salary { min, max, currency, period, isEstimate, rawText }`, `experience { minYears, maxYears }`, controlled lowercase `skills[]`, plain `descriptionText` (capped at `50,000` chars, zero HTML), `descriptionHash`, UTC `postedAt`/`validThrough`/`firstSeenAt`/`lastSeenAt`/`closedAt`, `status`, `sources[]`, `quality { flags, ghostRisk, completeness }`, optional `embedding` (`Buffer`). |
| `job_versions` (`JobVersion`) | Meaningful change log | `jobId`, `changedAt`, `changes [{ field, oldValue, newValue }]`, conditional `descriptionText` (stored only if `descriptionHash` changed). Capped at **20 versions per job**. |
| `companies` (`Company`) | Shared ATS & board registry | `name`, `normalizedName`, `domain`, `atsType`, `atsBoardSlug`, `careersUrl`, `discoveredBy` (`seed`/`search`/`manual`), health stats, `robotsStatus`. |
| `discovery_runs` (`DiscoveryRun`) | Scheduler & batch metrics | `startedAt`, `finishedAt`, `trigger`, `perSource[]`, `status`, `cursor`. |
| `user_jobs` (`UserJob`) | Private per-user job link & state | `userId`, `jobId` (nullable ref `jobs`), `manualJobId`, `status` (`new`/`saved`/`applied`/`interview`/`offer`/`rejected`/`dismissed`), `statusUpdatedAt`, `followUpAt`, `matchScore`, `verdict` (`yes`/`maybe`/`no`), `scoreBreakdown`, `whyMatched`, `whatsMissing`, `tags`, `events[]` (max 50), encrypted `{ v, iv, tag, ct }` private envelopes. |
| `manual_jobs` (`ManualJob`) | Private pasted/extension jobs | Same structure as `jobs` + `userId`, `linkedSharedJobId`; links to matching `jobs` atomically via transaction and encrypts `applyUrlEncrypted`, `descriptionEncrypted`, `notesEncrypted`. |
| `raw_payloads` (`RawPayload`) | Opt-in source debug archive | Gzip-compressed raw responses (`zlib.gzipSync`), max **3 runs per source**, disabled by default. |
| `ingest_errors` (`IngestError`) | Dead-letter queue (DLQ) | Invalid Zod records with `source`, `reason`, `errorCode`, `payloadHash`. |
| `tracker_jobs` (`Job`) | Legacy Kanban sync collection | Moved off `jobs` collection via migration `202612090001` cleanly. |

## 3. Explicit Indexes (`autoIndex: false` in Production)
Indexes are declared explicitly via `ensureStorageIndexes()` (`server/src/services/storage/ensureIndexes.js`) and `server/migrations/202612090002-explicit-storage-indexes.js`:
- `jobs`:
  - `{ fingerprint: 1 }` (`unique: true`)
  - `{ canonicalUrl: 1 }` (`unique: true, sparse: true`)
  - `{ status: 1, postedAt: -1 }`
  - `{ normalizedTitle: 1, status: 1 }`
  - `{ skills: 1 }`
  - `{ 'locations.country': 1, 'locations.city': 1 }`
  - `{ companyId: 1 }`
  - `{ lastSeenAt: 1 }`
  - Text index on `{ title: 'text', company: 'text', descriptionText: 'text' }` (`weights: { title: 10, company: 4, descriptionText: 1 }`)
- `job_versions`: `{ jobId: 1, changedAt: -1 }`
- `companies`: `{ normalizedName: 1 }` (`unique: true`), `{ isActive: 1, lastCheckedAt: 1 }`
- `user_jobs`:
  - `{ userId: 1, jobId: 1 }` (`unique: true, partialFilterExpression: { jobId: { $type: 'objectId' } }`)
  - `{ userId: 1, status: 1, statusUpdatedAt: -1 }`
  - `{ userId: 1, matchScore: -1, _id: -1 }`
  - `{ userId: 1, followUpAt: 1 }` (`partialFilterExpression: { followUpAt: { $type: 'date' } }`)
- `manual_jobs`: `{ userId: 1, createdAt: -1 }`, `{ userId: 1, fingerprint: 1 }`
- **TTL Indexes:**
  - `discovery_runs`: `{ startedAt: 1 }` -> **30 days**
  - `ingest_errors`: `{ createdAt: 1 }` -> **14 days**
  - `raw_payloads`: `{ createdAt: 1 }` -> **7 days**

## 4. Reading Data
- The Inbox query (`listUserInboxCursor`) uses cursor-based pagination `(matchScore, _id)` + `$lookup` against indexed `jobs`, projecting list-only fields and excluding `descriptionText`, `embedding`, `job_versions`, and `sources` internals.
- Full `descriptionText`, `job_versions`, and decrypted per-user fields (`notes`, `snapshot`, `resumeNote`, `appliedAnswers`, `contactNotes`) load lazily on detail (`GET /api/v1/discover/inbox/:id`).

## 5. Retention & Cost Controls (`pnpm run prune`)
- Plain text only (`descriptionText <= 50,000` chars; HTML discarded).
- Closed shared jobs (`status: 'closed'`) immediately drop vector `embedding`.
- Closed shared jobs older than **30 days** with zero saved/applied/interview/offer/rejected `user_jobs` links are deleted along with their `job_versions`. Any job saved/tracked by any user is preserved (and snapshots remain intact inside `user_jobs`).
- Dismissed `user_jobs` older than **14 days** retain only `{ userId, jobId, status: 'dismissed' }` (`dismissedHeavyPruned: true`) and strip heavy fields.
- Settings UI includes a live **Storage & Retention Dashboard** (`GET /api/v1/account/storage`) alerting at **70%** of `ATLAS_STORAGE_LIMIT_MB` (default `512`).
- Run manually via `pnpm run prune` (or `POST /api/v1/internal/cron/prune` weekly).

## 6. Migrations, Key Rotation, Backups & Integrity
- **Migrations (`migrate-mongo`):** `npm run migrate:status`, `npm run migrate:up`, `npm run migrate:down`.
- **Integrity audit:** `npm run integrity` (`POST /api/v1/internal/cron/integrity`).
- **Key rotation:** `npm run rotate:keys` (`reencryptKeys.js`) or `POST /api/v1/account/rotate-key`.
- **Encrypted Export & Restore Test:** `POST /api/v1/account/export-encrypted`, `npm run backup:export`, `npm run backup:restore-test`.
- **Account Deletion:** `DELETE /api/v1/account` deletes all `user_jobs`, `manual_jobs`, snapshots, and private collections for that user while leaving shared `jobs` and `companies` untouched.

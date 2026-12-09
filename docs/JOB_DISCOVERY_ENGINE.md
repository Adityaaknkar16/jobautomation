# JobPilot Job Discovery Engine

Architecture, compliance rules, configuration, and extension guide for JobPilot's multi-layer job discovery, normalization, deduplication, and explainable role-matching engine.

## 1. Hard Compliance & Security Rules
- **Open, permitted sources only:** Never crawls or scrapes `linkedin.com`, `naukri.com`, `indeed.com`, `glassdoor.*`, `twitter.com` / `x.com`, `wellfound.com`, `angel.co`, or `instahyre.com` (`isForbiddenJobHost` in `server/src/utils/ssrf.js`). For restricted boards, JobPilot generates safe browser search links (`GET /api/v1/sources/search-links`) and accepts manual URL/JD capture (`POST /api/v1/discover/capture` + browser extension).
- **`robots.txt` & politeness (`server/src/services/discovery/httpClient.js`):** Fetches `/robots.txt` per host before crawling, obeys `Disallow`/`Allow`/`Crawl-delay`, sends an honest `User-Agent` with `DISCOVERY_CONTACT_URL`, enforces a default per-host rate limit of 1 request per 2 seconds (`DEFAULT_HOST_RATE_LIMIT_MS = 2000`), retries `429`/`5xx` with exponential backoff, and caches conditional `GET` responses via `ETag` / `If-None-Match` and `Last-Modified` / `If-Modified-Since` in Mongo (`HttpCache`).
- **SSRF Protection (`server/src/utils/ssrf.js`):** Enforces HTTPS-only outbound requests (`SSRF_PROTOCOL_BLOCKED`), resolves DNS and rejects private/loopback/link-local ranges (`SSRF_PRIVATE_IP_BLOCKED`), validates every redirect hop (max 3 redirects), caps response bodies at 3 MB, and times out after 10 seconds.
- **No fabricated fields:** Missing salaries, dates, locations, or experience ranges are stored as `null` instead of being guessed.

## 2. RoleProfile & Title Normalization
- Each user gets an editable `RoleProfile` (`GET/PUT /api/v1/role-profile`, `POST /api/v1/role-profile/generate`, `POST /api/v1/role-profile/preview`) seeded from their Master Resume and Profile on first run.
- Includes weighted `targetTitles`, AI + deterministic alias `titleSynonyms` (`MAINTAINED_TITLE_SYNONYMS` + `TITLE_ALIASES`: `sde`, `swe`, `dev`, `developer`, `engineer`, `programmer`, `fullstack`, etc.), separated `seniority` extraction (`normalizeTitleAndSeniority`), `mustHaveSkills`, `niceToHaveSkills`, `avoidSkills`, `experienceMin`/`Max`, `employmentTypes`, `locations`, `remoteFromIndia`, `allowWorldwideRemote`, `minSalary`, `excludedCompanies`, `excludedKeywords`, and `language`.
- **Preview matches:** Tests any RoleProfile draft against 20 representative sample jobs before saving.

## 3. Discovery Layers (A–E)
- **Layer A — Public ATS JSON/XML Feeds (`server/src/services/discovery/adapters.js`):**
  - `greenhouse` (`boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true`)
  - `lever` (`api.lever.co/v0/postings/{company}?mode=json`)
  - `ashby` (`api.ashbyhq.com/posting-api/job-board/{company}`)
  - `workable` (`apply.workable.com/api/v1/widget/accounts/{company}`)
  - `smartrecruiters` (`api.smartrecruiters.com/v1/companies/{company}/postings`)
  - `recruitee` (`{company}.recruitee.com/api/offers/`)
  - `teamtailor` (`{company}.teamtailor.com/jobs.rss`)
  - `personio` (`{company}.jobs.personio.com/xml?language=en`)
- **Layer B — Company Discovery (`server/src/services/discovery/companyDiscovery.js`):**
  - Editable India/remote company and aggregator seeds (`BUNDLED_COMPANY_SEEDS`, `BUNDLED_AGGREGATOR_SEEDS`)
  - Official search API discovery (`POST /api/v1/sources/discover-companies`) via `BRAVE_SEARCH_API_KEY`, `GOOGLE_SEARCH_API_KEY` + `GOOGLE_SEARCH_CX`, or `SERPAPI_KEY` querying `site:boards.greenhouse.io`, `site:jobs.lever.co`, and `site:jobs.ashbyhq.com`, verifying boards live and tagging them `origin: 'discovered'`.
  - Career page ATS auto-detection (`platform: 'auto'` on `POST /api/v1/sources`) via `detectAtsFromHtml`.
- **Layer C — Structured Data, Sitemaps, RSS/Atom & Safe Fallback (`server/src/services/discovery/extractors.js`):**
  - Schema.org `JobPosting` (JSON-LD & HTML Microdata)
  - `sitemap.xml` & `<sitemapindex>` with `/jobs`/`/careers`/`/positions` URL filtering
  - RSS 2.0 & Atom feeds
  - Readability + Zod-validated AI extraction fallback (`extractJobWithAiFallback`), flagged `confidence: 'low'` in the inbox.
- **Layer D — Permitted Aggregator APIs:**
  - `adzuna` (`ADZUNA_APP_ID` + `ADZUNA_APP_KEY`), `jooble` (`JOOBLE_API_KEY`), `themuse`, `remotive`, `remoteok`, `arbeitnow`, `weworkremotely`, `hn_hiring` (Algolia), `himalayas`, `jobicy`, `workingnomads` — with provider attribution metadata shown on cards.
- **Layer E — Manual Capture:**
  - `POST /api/v1/discover/capture` and `POST /api/v1/extension/save-job` run the same extractor, SSRF guard, hard filter trace, and 6-factor scorer.

## 4. Deduplication & Lifecycle Tracking
- **3-tier duplicate resolution (`findExistingDuplicate`):**
  1. Normalized `canonicalUrlHash` (strips `utm_*`, `ref`, `gh_src`, fragments)
  2. Deterministic `dedupeKey` (`company + normalizedTitle + primaryLocation`)
  3. 5-word shingle Jaccard similarity (`>= 0.85`)
- Merged duplicates append to `sources[]`, keep the highest-priority `applyUrl` (`chooseBestApplyUrl` prefers direct ATS/company career links over aggregators), increment `repostCount`, and append changes (`Title`, `Compensation`, `Location`, `Description`, `Match score`) to `diffHistory`.
- Jobs unseen for 2 consecutive healthy runs of their owning source transition to `lifecycleStatus: 'closed'`.
- Sources failing 5 consecutive times are auto-disabled (`enabled: false`, `lastRunStatus: 'disabled'`) and logged/notified.

## 5. Explainable Scoring (0–100)
`scoreJobAgainstRoleProfile` in `server/src/services/discovery/matchingEngine.js` computes:
- **Title similarity:** `0–30`
- **Skills overlap + semantic similarity (Gemini/OpenRouter cached embeddings or deterministic TF-IDF cosine fallback):** `0–30`
- **Experience & seniority fit:** `0–15`
- **Location & remote compatibility:** `0–10`
- **Salary fit (neutral `5/5` if salary is missing):** `0–5`
- **Freshness (`<= 24h` = 10 down to `> 30d` = 1):** `0–10`

Each scored job carries `scoreBreakdown`, `whyMatched[]`, `whatsMissing[]`, and `qualityFlags[]`.

## 6. Environment Variables
Add these in `.env` (or Render Environment):
- `DISCOVERY_CONTACT_URL` — Contact URL included in outbound crawler `User-Agent`
- `DISCOVERY_USER_AGENT` — Optional explicit crawler `User-Agent` string
- `CRON_SECRET` — Shared secret protecting `POST /api/v1/internal/discovery/run`
- `BRAVE_SEARCH_API_KEY` — Optional Brave Search API key for automated ATS board discovery
- `GOOGLE_SEARCH_API_KEY` + `GOOGLE_SEARCH_CX` — Optional Google Programmable Search alternative
- `SERPAPI_KEY` — Optional SerpAPI alternative
- `ADZUNA_APP_ID` + `ADZUNA_APP_KEY` — Optional Adzuna India API credentials
- `JOOBLE_API_KEY` — Optional Jooble API key
- `GEMINI_API_KEY` / `GEMINI_DEFAULT_MODEL=gemini-3.5-flash-lite` / `OPENROUTER_API_KEY` — Used for semantic embeddings & AI fallback extraction (deterministic TF-IDF fallback runs cleanly if absent)

## 7. Scheduling Discovery Runs on Render
Configure a Render Cron Job (or GitHub Actions scheduled workflow) targeting your Render API service:
- **Schedule:** e.g. `0 */6 * * *` (every 6 hours)
- **Endpoint:** `POST https://<your-render-api>/api/v1/internal/discovery/run`
- **Headers:** `x-cron-secret: $CRON_SECRET` (or `Authorization: Bearer $CRON_SECRET`)
- **Behavior:** Acquires a distributed Mongo lease (`DiscoveryRunState`), resumes from `nextSourceCursor` across cycles, stops before the time budget (`maxDurationMs`, default `240000 ms`), and isolates single-source errors so healthy sources keep completing.

## 8. Adding a New ATS or Aggregator Adapter
1. Add the pure response parser function (`parse<Provider>Response`) in `server/src/services/discovery/adapters.js` throwing `ApiError.badRequest(..., 'SHAPE_CHANGED')` when expected fields are absent.
2. Register the adapter method `<provider>(source, ctx)` in `DISCOVERY_ADAPTERS` using `politeFetch(..., { allowedHosts })`, handling `res.notModified` (`304`), and returning `{ jobs, attribution, rawStatus, notModified }`.
3. Add `<provider>` to `SOURCE_PLATFORMS` in `server/src/models/Source.js` and `PLATFORM_OPTIONS` / `PLATFORM_LABELS` in `client/src/pages/DiscoveryPage.jsx`.
4. Add a recorded fixture JSON/XML in `server/tests/fixtures/discovery/` and unit tests in `server/tests/discoveryEngine.test.js`.

## 9. Known Limits
- Client-side JavaScript career portals that render jobs solely after SPA hydration without Schema.org JSON-LD, Microdata, sitemaps, RSS/Atom feeds, or embedded ATS links require enabling an optional headless browser worker (`ENABLE_HEADLESS_BROWSER=true`, disabled by default).
- Walled portals requiring authentication, CAPTCHAs, or anti-bot challenges are never bypassed; use the **Safe Links & Capture** workflow instead.

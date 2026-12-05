# JobPilot Security Architecture & Threat Model

## 1. Security Philosophy: Defense in Depth
JobPilot assumes that any single layer—including a database dump or stolen session cookie—can be compromised, and layers cryptographic and architectural controls so a single breach stays contained.

## 2. Envelope Encryption at Rest (AES-256-GCM)
- **Per-user Data Encryption Key (DEK):** Each user gets a random 32-byte AES-256-GCM DEK at registration (`server/src/utils/encryption.js`).
- **Master Key Wrapping (KEK):** User DEKs are encrypted using versioned master keys loaded from `ENCRYPTION_MASTER_KEYS` (`k1:<hex>,k2:<hex>`).
- **Ciphertext Envelope Format:** Every encrypted value is tagged as `enc:v1:<keyVersion>:<ivHex>:<authTagHex>:<cipherTextHex>`, enabling key rotation (`POST /api/v1/account/rotate-key`) without downtime.
- **Blind Indexing for Login:** User emails are indexed via HMAC-SHA256 (`emailHash`) using `EMAIL_HASH_SECRET`, while the actual email is stored encrypted in `emailEncrypted`.
- **Encrypted Fields:**
  - `Profile`: email, phone, city, state, country, PIN, LinkedIn, GitHub, portfolio, current/expected CTC, work authorization.
  - `Resume`: original filename, extracted text, structured parsed JSON, plus raw uploaded PDF/DOCX bytes stored outside public roots in `server/storage/encrypted-resumes/<uuid>.enc` and served only through authenticated, 60-second HMAC-signed URLs.
  - `Job` & `Application`: job link, location, JD text, notes, and timeline history notes.
  - `SavedAnswer`: keywords, aliases, and answers.
  - Phase 2 models: `ApiKeySecret` (encrypted API keys), `Resume` tailored versions, `EmailDraft`, `CoverLetterSnippet`, `JobSnapshot`, and `AnswerHistory`.
  - Phase 3 models: `DiscoveredJob` (link & description encrypted), `ForwardingInboxConfig` (address local token encrypted + token hashed), and `InboundEmailEvent` (sender, subject, sanitized plain-text body encrypted).
  - Phase 4 models: `ExtensionToken` (scoped SHA-256 hashed Bearer tokens `jp_ext_...` with expiration and instant revocation; never stored in plaintext).
  - Phase 5 models: `InterviewPrep` (prep kits encrypted), `MockInterviewSession` (conversation transcript & rubric feedback encrypted), `InterviewDebrief` (interviewers, questions asked, private reflections, and follow-up drafts encrypted), and `Offer` (base salary, signing/annual bonuses, equity grants, tax/COL assumptions, and notes encrypted inside `compensationEncrypted` — zero compensation figures stored in plaintext).
  - Phase 6 & 7 models: `Contact` (name, email, phone, LinkedIn URL, and notes encrypted), `CompanyResearch` (research briefing cards encrypted), and `OAuthToken` (Google access and refresh tokens DEK-encrypted at rest).

## 3. Authentication & Session Security
- **Password Hashing:** `argon2id` (`memoryCost: 65536, timeCost: 3`) with a 10+ character complexity policy and breached-password checks (`server/src/utils/passwordPolicy.js`).
- **Brute-Force Protection:** Rate limits on `/api/v1/auth`, progressive failure delays, and temporary account lockout (15 minutes after 5 failed attempts).
- **Short-Lived Access + Rotating Refresh Tokens:**
  - `jobpilot_access`: 15-minute JWT in `httpOnly`, `SameSite`, `Secure` (production) cookie.
  - `jobpilot_refresh`: 30-day rotating refresh JWT scoped to `/api/v1/auth` and tracked by `Session` family.
  - **Reuse Detection:** Presenting an already-rotated refresh token immediately revokes the entire session family and writes an `AuditLog` security alert (`REFRESH_REUSE_DETECTED`).
- **CSRF Protection:** Double-submit cookie (`jobpilot_csrf` + `X-CSRF-Token`) required on all cookie-authenticated mutating requests.
- **2FA (TOTP):** RFC 6238 6-digit codes with local QR generation (`qrcode`) and 8 single-use hashed recovery codes.
- **WebAuthn Passkeys (`server/src/routes/v1/passkeys.routes.js`):** SimpleWebAuthn registration/login with encrypted public keys and mandatory recent re-authentication (`REAUTH_REQUIRED`, 10-minute window) before adding or removing passkeys.
- **New-Device Login Alerts & Emergency Panic Lockdown (`server/src/services/panicService.js`):** Unrecognized device/IP logins send an email with a single-use `"This wasn't me"` lockdown link. Activating the Panic button (from Settings or the alert link) locks the account (`panicLocked`), revokes all `Session` refresh families, `ExtensionToken` keys, `ApiKeySecret` keys, disconnects `OAuthToken` (Gmail/Calendar) and Telegram links, clears WebAuthn challenges, logs `PANIC_ACTIVATED`, and requires a password reset + 2FA to unlock.

## 4. Application & Network Hardening
- **AI Spending & Abuse Protection (`server/src/services/spendingMeter.js`):** Counts input/output tokens and estimated USD spend per request, enforces hard user-configurable monthly caps (`AI_SPENDING_CAP_REACHED`), and enforces per-feature hourly rate limits (`AI_FEATURE_RATE_LIMIT`) to prevent runaway AI loops.
- **NoSQL Injection Prevention:** `sanitizeNoSqlMiddleware` rejects `$` operators and dotted keys across `body`, `query`, and `params`; every route validates inputs via strict `zod` schemas.
- **File Upload Hardening:** Only `.pdf` and `.docx` uploads allowed (5 MB max), verified by magic bytes (`%PDF-` and `PK\x03\x04`), stored under randomized UUID names, with an optional antivirus scanner hook.
- **SSRF Protection (`server/src/utils/ssrf.js`):** Outbound fetches enforce HTTPS, host allow-lists, private/loopback/link-local IP blocking (including IPv4-mapped IPv6), DNS resolution verification against private ranges, disabled redirects, timeouts, and streaming size caps.
- **Public Discovery & ToS Safety (`server/src/services/jobDiscovery.js`):** Only documented public ATS JSON boards (`boards-api.greenhouse.io`, `api.lever.co`, `api.ashbyhq.com`, `apply.workable.com`) and open feeds (`remoteok.com`, `remotive.com`, `weworkremotely.com`, `hn.algolia.com`) are queried, enforcing cached `robots.txt` rules, polite delays, retries, and no scraping of LinkedIn/Naukri/Indeed/Wellfound/X.
- **Forwarding Inbox & Inbound Email Security (`server/src/services/forwardingInbox.js`):** Avoids broad Gmail OAuth tokens; protects `POST /api/v1/inbound-email/webhook` with HMAC-SHA256 signature verification over raw body + 5-minute timestamp replay window (`X-JobPilot-Timestamp` / `X-JobPilot-Signature`), enforces per-user sender allow-lists (`SENDER_NOT_ALLOWED`), strips `<script>`, `<style>`, `<iframe>`, and `<img>` tracking pixels before encrypted storage, deduplicates by `messageId`, supports instant address rotation, and never modifies tracked job statuses without explicit user confirmation.
- **Telegram Capture & Cron Isolation (`server/src/services/telegramService.js`, `server/src/routes/v1/internal.routes.js`):** `POST /api/v1/telegram/webhook` enforces constant-time `X-Telegram-Bot-Api-Secret-Token` validation, uses short-lived hashed `/link` codes, and silently ignores any unlinked Telegram `chatId`. External scheduled discovery and daily digests run only via `/api/v1/internal/cron/*` guarded by constant-time `X-Cron-Secret`.
- **Chrome Extension Security (`extension/`, `server/src/middleware/extensionAuth.js`):**
  - Uses MV3 with strict CSP (`script-src 'self'; object-src 'self'`), no `web_accessible_resources` (prevents extension fingerprinting), no `<all_urls>` host permissions, and automatic Score Overlay injection restricted solely to supported public ATS boards (`greenhouse.io`, `lever.co`, `ashbyhq.com`, `workable.com`, `myworkdayjobs.com`, `smartrecruiters.com`).
  - Authenticates exclusively via scoped, revocable, expiring `Bearer jp_ext_...` tokens (`read:profile`, `write:jobs`, `read:answers`, `ai:answer`) kept in `chrome.storage.local` (never `chrome.storage.sync`), cleanly separated from web session cookies.
  - All Shadow DOM Score Overlay and Side Panel text uses `textContent` DOM nodes (zero `innerHTML`) to prevent DOM XSS from untrusted postings; autofill skips `password`, `hidden`, `file`, bank, payment, and tax/government ID fields and never clicks Submit buttons.
  - Production CORS allows a `chrome-extension://<id>` origin only when explicitly listed in `EXTRA_ALLOWED_ORIGINS`.
- **Google OAuth Least-Privilege & Login-CSRF (`server/src/services/googleOAuthService.js`, `server/src/routes/v1/googleOAuth.routes.js`):**
  - Strictly requests `https://www.googleapis.com/auth/gmail.compose` (Gmail drafts only — never sends mail and never requests broad inbox read scopes) and `https://www.googleapis.com/auth/calendar.events`.
  - Binds signed 10-minute `state` JWT tokens to an `httpOnly` `jp_oauth_state` nonce cookie validated in constant time on callback to prevent Login-CSRF.
  - Sanitizes `To` and `Subject` headers against `\r\n` CRLF header injection before encoding RFC 2822 Gmail drafts, routes all token/API calls through SSRF host-allow-listed `safeFetch` (`oauth2.googleapis.com`, `gmail.googleapis.com`, `www.googleapis.com`), and revokes tokens upstream on disconnect or Panic Lockdown.
- **Logging & Redaction:** `pino` redacts auth headers, cookies, passwords, keys, resume text, JD text, notes, and PII.
- **Tenant Isolation:** Every database query is explicitly scoped by `userId`.

## 5. Privacy Controls & Honest Limits
- **AI Privacy Mode:** Enabled by default; strips emails, phone numbers, street/PIN addresses, and dates of birth before text is sent to OpenRouter or Google Gemini (`server/src/utils/privacy.js`).
- **Audit Trail & Data Rights:** `AuditLog` tracks sensitive actions; users can export all decrypted data (JSON or Excel) or delete their entire account and encrypted files (`DELETE /api/v1/account`).
- **Honest Limit (Not Zero-Knowledge E2EE):** Because the server must read user data to run AI tailoring, job matching, scheduled workers, and search, JobPilot provides **strong encryption at rest and in transit**, not zero-knowledge client-side end-to-end encryption. Anyone with root access to both the running server process/env master key and the database could decrypt data in memory.

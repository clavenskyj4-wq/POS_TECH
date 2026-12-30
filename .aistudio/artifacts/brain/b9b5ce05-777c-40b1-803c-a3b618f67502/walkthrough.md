# Security Summary

**Reviewed Files**: 22+ core files (`server.ts`, `src/server/*`, `supabase/functions/*`, `supabase/migrations/030_*`, `src/services/*`, `src/contexts/AuthContext.tsx`, `src/database/supabaseClient.ts`, `package.json`, `vite.config.ts`, `.env.example`)
**Issues Resolved**: 5 (plus configuration and dependency items flagged below as `Needs Follow-Up`)

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Anti-bot Bypass | `supabase/functions/trial-evaluate/index.ts` | 57 | When `TURNSTILE_SECRET_KEY` was configured, omitting `turnstile_token` skipped rejection. | High | Fixed | Rejected any missing or failed Turnstile token whenever `TURNSTILE_SECRET_KEY` is configured. |
| Missing Cron Auth Gate | `supabase/functions/trial-lifecycle-cron/index.ts` | 16 | If `CRON_SECRET` was unset, the scheduled batch function ran without authentication using the service role key; comparison used `!==`. | High | Fixed | Failed closed with HTTP 500 when `CRON_SECRET` is missing and verified `x-cron-secret` with constant-time comparison. |
| Timing-Sensitive Code Check | `supabase/functions/trial-otp/index.ts` | 143 | OTP HMAC verification compared strings with `!==`. | Medium | Fixed | Added `timingSafeEqualStrings` in `supabase/functions/_shared/crypto.ts` and switched verification to constant-time comparison. |
| Email Endpoint Abuse Protection | `server.ts` & `src/services/approvalEmailService.ts` | 327 / 334 | `/api/emails/send` skipped origin verification when `Origin`/`Referer` were omitted and had no body-size cap. | Medium | Fixed | Required `X-Requested-With: POS_TECH`, preserved same-origin host check, and capped subject (`200` chars), HTML (`150 KB`), and text (`50 KB`). |
| Printable HTML Image Attribute Guard | `src/services/barcodeLabelService.ts` | 182 | Custom imported label `image_data_url` was interpolated into an `<img>` `src` attribute without strict base64 regex validation or HTML escaping. | Medium | Fixed | Validated strict `data:image/(png\|jpeg\|jpg\|webp);base64,...` format and escaped the attribute value before inserting into printable HTML. |
| Spreadsheet Library Advisories | `package.json` (`xlsx@0.18.5`) | 39 | Dependency audit reported 2 high advisories in `xlsx@0.18.5` (used for spreadsheet import/export) and 4 moderate advisories in build-time `glob`/`minimatch`. | High | Needs Follow-Up | Replace `xlsx` with `exceljs` or the patched SheetJS release from SheetJS's official distribution; update `vite-plugin-pwa` when an upstream bump updates `workbox-build`. |
| Runtime Secrets & External Setup | `.env.example` & Supabase Edge Functions | 1–17 | Secrets (`TRIAL_FINGERPRINT_SECRET`, `TRIAL_OTP_SECRET`, `SESSION_SECRET`, `CRON_SECRET`, `RESEND_API_KEY` or `SMTP_*`, `SMS_WEBHOOK_URL`, `TURNSTILE_SECRET_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) must be set in production. | High | Needs Follow-Up | Configure stable values in environment secrets so HMAC trial fingerprints survive restarts and OTP/email/cron protections run cleanly. |
| Broad Edge Function CORS | `supabase/functions/_shared/crypto.ts` | 96 | Edge Functions currently allow `Access-Control-Allow-Origin: *`. | Low | Needs Follow-Up | Restrict to your production web domain once finalized. |
| Unused Turnstile UI Widget | `src/pages/RegisterPage.tsx` | — | `VITE_TURNSTILE_SITE_KEY` is listed in `.env.example` and verified server-side, but no Turnstile widget is rendered in the registration UI yet. | Medium | Needs Follow-Up | Render the Turnstile widget in registration before enabling `TURNSTILE_SECRET_KEY`, otherwise registrations will be rejected. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Image Proxy Outbound Protection | `src/server/productImageSearch.ts` | Validates `http:`/`https:`, resolves DNS, blocks loopback/private/metadata IP ranges, limits redirects (3), enforces image MIME types, and caps downloads at 6 MB. |
| Password Hashing & Verification | `server.ts` | Uses per-user random salt with `scrypt` and `crypto.timingSafeEqual`, plus IP rate-limiting on `/api/auth/verify-password` and `/api/auth/admin-reset/verify`. |
| Google Sign-In Token Handling | `src/services/googleAuthService.ts` | Keeps the OAuth access token strictly in memory (never written to `localStorage` or `sessionStorage`). |
| Database Access Isolation | `supabase/migrations/030_trial_security_functions_rls.sql` | Enables Row Level Security on all 8 trial-security tables, restricts registry and security event logs to Super Admin, and runs `pg_cron` safely with single-quoted SQL strings. |
| Email Header Safety | `server.ts` | Strips CR/LF characters and validates recipient and reply-to email addresses before sending via Resend or SMTP. |
| Client-Side Secrets Boundary | `src/` | Zero `service_role`, private API keys, or SMTP credentials appear in browser code; only `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_APP_MODE` are read on the client. |

## PoC Verification

### 1. Turnstile Anti-Bot Bypass in `trial-evaluate`

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Anti-Bot Enforcement |
| Impact | High |
| Affected File | `supabase/functions/trial-evaluate/index.ts:57` |
| Test Scenario | `POST /functions/v1/trial-evaluate` with no `turnstile_token` while `TURNSTILE_SECRET_KEY` is configured. |

#### How It Was Fixed
Removed the extra `&& body.turnstile_token` condition so that whenever `TURNSTILE_SECRET_KEY` is set, missing or invalid tokens are rejected with HTTP 403.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated client submits `POST` with `{ email, name }` and no `turnstile_token`. | Request reaches line 56 |
| 2 | `verifyTurnstileToken(turnstileSecret, undefined, clientIp)` sees `secretKey` set and `!token`. | Returns `false` |
| 3 | Line 57 checks `if (turnstileSecret && !captchaPassed)`. | Returns HTTP `403` (`Vérification anti-bot requise ou échouée.`) |

#### Conclusion
**Fix Verified** - Omitting `turnstile_token` can no longer bypass Turnstile verification when `TURNSTILE_SECRET_KEY` is enabled.

### 2. Unauthenticated Cron Trigger & Non-Constant-Time Secret Check

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Auth Gate on Scheduled Worker |
| Impact | High |
| Affected File | `supabase/functions/trial-lifecycle-cron/index.ts:15` |
| Test Scenario | `POST /functions/v1/trial-lifecycle-cron` when `CRON_SECRET` is unset or with a wrong `x-cron-secret` header. |

#### How It Was Fixed
Enforced fail-closed rejection (HTTP 500) if `CRON_SECRET` is missing, and compared the incoming `x-cron-secret` using constant-time `timingSafeEqualStrings`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Caller invokes `POST /functions/v1/trial-lifecycle-cron` with no secret configured. | Hits `if (!cronSecret)` at line 15 |
| 2 | Handler exits before calling `createClient(supabaseUrl, serviceKey)`. | Returns HTTP `500` |
| 3 | When `CRON_SECRET` is configured and caller supplies a wrong header value. | `timingSafeEqualStrings` returns `false` → HTTP `401` |

#### Conclusion
**Fix Verified** - The service-role lifecycle batch worker can only execute when `CRON_SECRET` is configured and matched in constant time.

### 3. Constant-Time OTP Verification

#### Summary
| Field | Value |
|---|---|
| Issue Type | Timing-Sensitive Hash Comparison |
| Impact | Medium |
| Affected File | `supabase/functions/trial-otp/index.ts:143` |
| Test Scenario | `POST /functions/v1/trial-otp` with `{ action: "verify", phone, code: "000000" }`. |

#### How It Was Fixed
Replaced `expectedHash !== rec.code_hash` with `timingSafeEqualStrings` from `supabase/functions/_shared/crypto.ts`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Verification request computes `expectedHash` via HMAC-SHA256. | Line 142 produces hex digest |
| 2 | `timingSafeEqualStrings` XOR-folds all bytes before returning equality. | No early exit on mismatch |
| 3 | Mismatch increments attempt counter and logs `trial_otp_failed`. | Returns HTTP `400` |

#### Conclusion
**Fix Verified** - OTP HMAC comparison now runs in constant time for equal-length digests.

### 4. Unauthenticated Email Relay Abuse & Oversized Body

#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Site / Relay Abuse Guard |
| Impact | Medium |
| Affected File | `server.ts:328` |
| Test Scenario | Direct `POST /api/emails/send` without `X-Requested-With: POS_TECH` or with a 200 KB HTML body. |

#### How It Was Fixed
Required `X-Requested-With: POS_TECH`, capped subject/HTML/text lengths, and added the header in `src/services/approvalEmailService.ts`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Direct `POST /api/emails/send` arrives without `X-Requested-With: POS_TECH`. | Line 328 returns HTTP `403` |
| 2 | Request with the header and >150 KB HTML arrives. | Line 369 returns HTTP `413` |
| 3 | Legitimate app request from `approvalEmailService.ts` includes header and valid origin. | Processed normally |

#### Conclusion
**Fix Verified** - Naive cross-site/external POSTs and oversized payloads are rejected before reaching Resend or SMTP.

### 5. Printable Label Image Attribute Escaping

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsanitized HTML Attribute Interpolation |
| Impact | Medium |
| Affected File | `src/services/barcodeLabelService.ts:180` |
| Test Scenario | Corrupted/crafted `image_data_url` containing `data:image/png;base64," onerror="alert(1)`. |

#### How It Was Fixed
Restricted `custom.image_data_url` to a strict base64 image regex (`png`, `jpeg`, `jpg`, `webp`) and escaped attribute characters via `escapeHtml`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Crafted data URL reaches custom label renderer at line 180. | Regex test fails |
| 2 | `safeCustomImg` evaluates to `''`. | `<img>` element is omitted safely |
| 3 | Valid base64 PNG/JPEG/WebP data URL matches regex. | Escaped value rendered cleanly |

#### Conclusion
**Fix Verified** - Only validated, HTML-escaped base64 image URIs can be inserted into printable label HTML.

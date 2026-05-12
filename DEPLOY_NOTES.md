# Krafthaus Deployment Notes

## What is now wired

- Marketing site: `/`
- Pilot intake API: `/api/pilot-intake`
- Public intake status page: `/status/:intakeId`
- Case data API: `/api/site-case`
- Live case generator API: `/api/generate-live-case`
- CTA tracking API: `/api/track-event`
- Readiness API: `/api/readiness`
- Admin lifecycle update API: `/api/admin-intake-update`
- Intake status API: `/api/intake-status`

## Environment variables (Vercel)

### Pilot intake security controls

- `KRAFTHAUS_ALLOWED_ORIGINS` (comma-separated, e.g. `https://krafthaus.vercel.app,https://yourdomain.com`)
- `KRAFTHAUS_PILOT_RATE_WINDOW_MS` (default `900000`, i.e. 15 minutes)
- `KRAFTHAUS_PILOT_RATE_MAX_IP` (default `8` per window)
- `KRAFTHAUS_PILOT_RATE_MAX_EMAIL` (default `3` per window)
- `KRAFTHAUS_DECISION_EVAL_RATE_WINDOW_MS` (default `900000`, i.e. 15 minutes)
- `KRAFTHAUS_DECISION_EVAL_RATE_MAX_IP` (default `20` per window)

Behavior now includes origin/referer checks, per-IP/email rate limiting, decision-evaluation rate limiting, and abuse guards (field length, decision type allowlist, honeypot field, suspicious payload checks).

### Clerk auth (required for dashboard sign-in)

Set both:

- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
- `CLERK_SECRET_KEY`

Optional overrides (normally auto-derived from the publishable key):

- `CLERK_FRONTEND_API_URL`
- `KRAFTHAUS_CLERK_SIGN_IN_URL`
- `CLERK_JWKS_URL`
- `CLERK_ALLOWED_ISSUERS`
- `CLERK_API_URL` (default `https://api.clerk.com`)

Krafthaus now derives JWKS + issuer + sign-in endpoint from the configured Clerk publishable key, so it no longer depends on Decide Clerk domains.

Current production note as of April 1, 2026:

- `www.krafthaus.app` is intentionally isolated from Decide auth again.
- Production app keys can be swapped independently of code deploys via Vercel envs.
- After the production Clerk instance is created, its DNS records must resolve before sign-in works.

Current Clerk production DNS targets for `krafthaus.app`:

- `clerk.krafthaus.app` -> `frontend-api.clerk.services`
- `accounts.krafthaus.app` -> `accounts.clerk.services`
- `clkmail.krafthaus.app` -> `mail.wdiaqd89xli0.clerk.services`
- `clk._domainkey.krafthaus.app` -> `dkim1.wdiaqd89xli0.clerk.services`
- `clk2._domainkey.krafthaus.app` -> `dkim2.wdiaqd89xli0.clerk.services`

The first two records unblock auth UI. The mail and DKIM records are required for Clerk email delivery.

### Pilot intake storage (recommended)

Set both:

- `KRAFTHAUS_SUPABASE_URL`
- `KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY`

Optional:

- `KRAFTHAUS_PILOT_INTAKE_TABLE` (default `pilot_intakes`)

With storage configured, `/api/pilot-intake` writes validated submissions to Supabase via PostgREST.
If neither storage variable is set, intake falls back to log-only mode.
If only one is set, the endpoint returns `503` until config is completed.

### Pilot intake email notification (optional)

Set all:

- `KRAFTHAUS_NOTIFY_EMAIL_TO` (comma-separated recipients, e.g. `hello@krafthaus.app`)
- `KRAFTHAUS_NOTIFY_EMAIL_FROM` (verified sender, e.g. `Krafthaus <alerts@yourdomain.com>`)
- `RESEND_API_KEY` (or `KRAFTHAUS_RESEND_API_KEY`)

Optional:

- `KRAFTHAUS_NOTIFY_EMAIL_SUBJECT_PREFIX` (default `Krafthaus intake`)

Notification failures do not block intake writes to Supabase.

### Intake lifecycle status + customer update emails (recommended)

Set:

- `KRAFTHAUS_STATUS_PAGE_BASE_URL` (e.g. `https://www.krafthaus.app`)
- `KRAFTHAUS_CLIENT_EMAIL_FROM` (verified sender)

Optional:

- `KRAFTHAUS_CLIENT_EMAIL_REPLY_TO`
- `KRAFTHAUS_CLIENT_EMAIL_SUBJECT_PREFIX` (default `Krafthaus update`)

These power lifecycle emails sent by `/api/admin-intake-update` for scope confirmation, payment confirmation, and delivery updates.

### Payment links used by admin lifecycle actions (optional)

Set one or more:

- `KRAFTHAUS_STRIPE_PAYMENT_LINK_1KPI`
- `KRAFTHAUS_STRIPE_PAYMENT_LINK_5KPI`
- `KRAFTHAUS_STRIPE_PAYMENT_LINK_10KPI`
- `KRAFTHAUS_STRIPE_PAYMENT_LINK_DEFAULT`

When scope is confirmed in admin, payment link can be auto-attached based on KPI brief count.

### Real case study on homepage (optional but recommended)

Option A: set all individual keys:

- `KRAFTHAUS_CASE_SAMPLE=false`
- `KRAFTHAUS_CASE_TITLE="..."`
- `KRAFTHAUS_CASE_SUMMARY="..."`
- `KRAFTHAUS_CASE_VOTES="..."`
- `KRAFTHAUS_CASE_LEAD="..."`
- `KRAFTHAUS_CASE_VERDICT="YES|NO"`
- `KRAFTHAUS_CASE_DATE="..."`

Option B: set one JSON blob:

- `KRAFTHAUS_CASE_JSON`

Example value:

```json
{"sample":false,"title":"Pricing anchor decision for ...","summary":"Scope: ... Window: ... Result: ...","votes":"124","lead":"+31%","verdict":"YES","date":"Feb 2026"}
```

### Live discovered case snapshot (recommended)

Backed by Supabase and generated from live decide runtime config + optional live metrics token.

Set:

- `KRAFTHAUS_LIVE_CASE_TABLE` (default `live_case_snapshots`)

Optional:

- `KRAFTHAUS_LIVE_CASE_CRON_SECRET` (required only if triggering `/api/generate-live-case` via cron header/query instead of admin token)
- `KRAFTHAUS_DECIDE_RUNTIME_CONFIG_URL` (default `https://www.decide.fyi/api/runtime-config`)
- `KRAFTHAUS_DECIDE_METRICS_URL` (default `https://www.decide.fyi/api/metrics`)
- `KRAFTHAUS_DECIDE_METRICS_TOKEN` (for full metrics access if decide metrics endpoint is token-gated)
- `KRAFTHAUS_DECIDE_API_BASE_URL` (optional; runtime evaluation defaults to `backendOrigin` from runtime-config)
- `KRAFTHAUS_DECIDE_API_KEY` (recommended; runtime evaluation auth for `POST /api/decide`)
- `KRAFTHAUS_DECIDE_PROXY_SHARED_TOKEN` (optional alternative auth when using trusted proxy mode)
- `KRAFTHAUS_LIVE_CASE_EVALUATE_RUNTIME` (`true` by default; set `false` to skip runtime evaluation call and use local scoring)

Compatibility: if `KRAFTHAUS_DECIDE_API_KEY` is unset, runtime evaluation falls back to legacy `DECIDE_API_KEY` / `DECIDE_INTERNAL_API_KEY` / `DECIDE_BACKEND_API_KEY`.

Trigger example:

- `POST /api/generate-live-case` with `Authorization: Bearer <KRAFTHAUS_ADMIN_TOKEN>`
- or include `x-live-case-cron: <KRAFTHAUS_LIVE_CASE_CRON_SECRET>`
- Trusted generator calls (admin + cron) default to `forcePaidReady=true` so operator-assisted submissions do not fail on paid-ready gates.
- To intentionally evaluate raw gate status, pass `forcePaidReady=0` in query/body.

After generation, `/api/site-case` serves the latest stored snapshot (live-first), and sample PDF links resolve to `/memo-pdf?live=1` for the memo and `/audit-pdf?live=1` for the audit packet.

## Smoke checks

- Run the script: `./scripts/smoke-check.sh`
- Run against another target: `./scripts/smoke-check.sh https://krafthaus.vercel.app`
- Strict readiness mode (fails unless launch-ready): `CHECK_COMMERCIAL_READINESS=1 ./scripts/smoke-check.sh`
- Skip live intake POST during tests: `CHECK_PILOT_INTAKE=0 ./scripts/smoke-check.sh`
- Skip section-route checks: `CHECK_WORKFLOW_ENDPOINTS=0 ./scripts/smoke-check.sh`

Expected for intake (storage configured): `{"ok":true,"intakeId":"...","routed":false,"stored":true,"mode":"supabase","notified":true|false}`
Expected for intake (no storage configured): `{"ok":true,"intakeId":"...","routed":false,"stored":false,"mode":"log-only","notified":true|false}`

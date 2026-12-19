# Security Review Checklist — Cloudflare Workers + TanStack Start + D1 + LLM

Use this semantic checklist alongside `scripts/scan.mjs` whenever reviewing feature PRs or preparing a production release.

## 1. Secrets & SSR Boundary Isolation
- [ ] No private API keys (`BF16_API_KEY`, `EVOLINK_API_KEY`, `OPENROUTER_API_KEY`, `COMMERCE_AUTH_SECRET`, `A7S_SECRET_KEY`, payment webhook secrets) are referenced in client routes, components, or `vite.config.ts` `define`.
- [ ] Only public configuration crosses the Vite build boundary (`src/studio/site.ts`).
- [ ] Runtime config changes via `src/kernel/runtime-config.ts` never touch `PROTECTED_CONFIG_KEYS` and enforce `assertEndpointSecretsResupplied()` whenever any authenticated external URL changes.

## 2. Authentication, Sessions & Owner Controls
- [ ] Browser cookies use `HttpOnly`, `SameSite=Strict` (or `Lax` for OAuth redirects), and `Secure` on HTTPS.
- [ ] All state-changing endpoints validate same-origin `Origin` headers and do not accept unverified cross-origin mutations.
- [ ] Owner write APIs (`/api/owner/directory/*` and custom admin routes) enforce verified owner identity, mandatory `X-Owner-Confirm-Token` / confirmation checks, D1 sliding-window rate limiting, and immutable audit logging.
- [ ] Bot-sensitive sign-up/sign-in endpoints invoke `src/turnstile.ts` when Turnstile is enabled.

## 3. D1 SQL, Commerce Ledger & Private R2 Storage
- [ ] Every D1 SQL query uses `.bind(...)` parameter placeholders; zero string interpolation of user input into SQL.
- [ ] Historical Commerce migrations (`commerce/migrations/0001..0008`) remain untouched; custom business tables live under `app_*` with separate migrations.
- [ ] Private R2 objects are served through authenticated Worker checks with `Cache-Control: private, no-store` — never via an exposed public bucket hostname.
- [ ] Missing `/assets/*` paths return `404` with `Cache-Control: no-store`, never `immutable` and never `Set-Cookie`.

## 4. External HTTP, Webhooks & Embeds
- [ ] Server-side `fetch()` calls enforce `redirect: 'error'` and strict hostname allowlists (`secureOrigin` / `media.outputHosts`).
- [ ] Payment webhooks verify cryptographic signatures and idempotently deduplicate events before granting credits or entitlements.
- [ ] Third-party analytics or support chat IDs pass through `safeEmbedSetting()` in `src/kernel/embed-ids.ts` before rendering.

## 5. AI & LLM Safety
- [ ] User prompts sent to text/image/video models are length-bounded, rate-limited, and never concatenated into system-privileged tool arguments without schema validation.
- [ ] Model outputs rendered in the browser are rendered as plain text or sanitized Markdown (never raw `dangerouslySetInnerHTML`).
- [ ] Billable AI calls enforce credit reservation / authorization before invoking upstream providers.

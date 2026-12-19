# Configuration & Environment Reference

[简体中文](CONFIGURATION.zh-CN.md) · [Installation Guide](INSTALLATION.md) · [Agent Guide (`START.md`)](../START.md)

FreeStack cleanly separates **build-time configuration** (read from `site.config.json` and shell `STARTER_*` variables during `cf build` / `cf deploy`) from **runtime Worker bindings & secrets** (read from `env.*` via `.dev.vars` locally or Cloudflare Worker secrets in production).

> See [`template/.dev.vars.example`](../template/.dev.vars.example) for a copy-ready runtime template. Never commit `.dev.vars`, `.env*`, or `*.secrets.json`.

---

## 1. How `DEMO_MODE` Is Derived (Live AI & Commerce Activation)

`site.config.json` **does not** have a `demoMode` field — adding a `demoMode` key to `site.config.json` is a no-op. Instead, the Worker's `DEMO_MODE` binding is **automatically derived at build time** by `cloudflare.config.ts` and `commerce/bindings.ts` (and strictly asserted by `scripts/deployment.mjs` as `DEMO_MODE === String(!commerce && !media)`):

- **Default (`DEMO_MODE='true'`)**: Every generation route returns prebuilt sample files at **$0 cost** even if `BF16_API_KEY`, `OPENROUTER_API_KEY`, or `EVOLINK_API_KEY` is present in `.dev.vars`.
- **Automatic switch to `DEMO_MODE='false'`**: Happens automatically whenever **either** condition is active (and `officialDemo` / `testProtection` are `false`):
  1. **Live Media** (`template/scripts/runtime.ts` `checkRuntime()` contract): Requires `media` to be installed **and** either active Commerce (`STARTER_COMMERCE_ACTIVE=true`) or dedicated standalone `owner` mode (`pnpm media:owner`), then merge `media.enabled: true` together with `units` for your installed capabilities, `callbackOrigin`, and `outputHosts` into `site.config.json` (plus matching D1/R2/Queue/Container resources). Enabling Commerce alone without `media.enabled: true` sets `DEMO_MODE='false'` for Commerce routes but does **not** emit `MEDIA_LIVE`.
  2. **Live Commerce**: Build-time shell variable `STARTER_COMMERCE_ACTIVE=true` is set (along with `STARTER_COMMERCE_DB_ID`, `STARTER_COMMERCE_ORIGIN`, and `STARTER_COMMERCE_MODE`).
- **Official demo mode vs. self-hosted project**: Builds with `officialDemo: true` are permanently locked to Demo Mode. To test **real AI generation** in your own self-hosted project:
  1. Ensure `officialDemo: false` and `testProtection: false` in `site.config.json`.
  2. Install `media` and select active Commerce (`STARTER_COMMERCE_ACTIVE=true`) or standalone `owner` mode (`pnpm media:owner`), then merge `media.enabled: true` plus `media.units` (matching installed capabilities), `media.callbackOrigin`, and `media.outputHosts` into `site.config.json`.
  3. Provide your selected provider secrets — built-in defaults `BF16_API_KEY` and/or `EVOLINK_API_KEY`, or `OPENROUTER_API_KEY` when `media.textProvider: "openrouter"` + `media.openrouterModel` are set in standard Commerce live media — in untracked `.dev.vars` (for local `cf dev`) or an external `0600` JSON secrets file (for `cf deploy` / `media:owner`).

---

## 2. Build-Time Shell Variables (`process.env.STARTER_*`)

Set these in the shell **before** `cf build` / `cf deploy` (they are compiled into Worker bindings by `cloudflare.config.ts`, `commerce/bindings.ts`, and `media/config.ts` — placing them only in `.dev.vars` has no effect):

| Variable | Module | Default | Description |
| --- | --- | --- | --- |
| `STARTER_RATE_LIMIT_DB_ID` | Core | unset | D1 UUID to bind shared `RATE_LIMIT_DB` (`migrations/0001_rate_limits.sql`); falls back to process-local memory when unset |
| `STARTER_TURNSTILE_SITE_KEY` / `STARTER_TURNSTILE_HOSTNAMES` | Core / Turnstile | unset | Enable optional **Cloudflare Turnstile** bot protection on template account sign-up and sign-in (email magic-link login/sign-up `login`, password registration `signup`, password login `login`); binds `TURNSTILE_SECRET_KEY` secret |
| `STARTER_MEDIA_OWNER_DB_ID` | Media Owner | unset | Dedicated D1 UUID for owner studio (`pnpm media:owner` manages this automatically) |
| `STARTER_MEDIA_OWNER_ORIGIN` | Media Owner | unset | Exact HTTPS Worker origin for owner studio |
| `STARTER_VERSION_READ_TOKEN` | Deploy CLI | unset | Local bearer token used by `scripts/deploy.mjs` to inspect protected `/api/version` |
| `STARTER_COMMERCE_ACTIVE` | Commerce | unset | Set `'true'` to bind Commerce D1, auth, mail, and payment configuration |
| `STARTER_COMMERCE_DB_ID` | Commerce | unset | Required D1 UUID when `STARTER_COMMERCE_ACTIVE=true` |
| `STARTER_COMMERCE_ORIGIN` | Commerce | unset | Exact origin (`https://...`, or `http://127.0.0.1:<port>` in `test` mode) |
| `STARTER_COMMERCE_MODE` | Commerce | unset | Required `'test'` or `'live'` when Commerce is active |
| `STARTER_COMMERCE_TEAMS` | Commerce | `'false'` | Enable optional team workspaces & invitations |
| `STARTER_COMMERCE_AGENT` | Commerce | `'false'` | Enable user-scoped `/account/apikeys` Agent API tokens (legacy hash routes such as `/account#keys` redirect automatically) |
| `STARTER_COMMERCE_REDEEM` | Commerce | unset | Set `'true'` at build time to compile `COMMERCE_REDEEM_ENABLED=true` for storefront redeem-code redemption |
| `STARTER_COMMERCE_PASSWORD` | Commerce | unset | Set `'true'` to enable PBKDF2-SHA256 email + password auth |
| `STARTER_COMMERCE_GOOGLE_ONE_TAP` | Commerce | unset | Set `'true'` for Google One Tap on the HTTPS sign-in page, independently of redirect OAuth. [Google Cloud setup and sign-in checks](../modules/commerce/commerce/google-one-tap.md) |
| `STARTER_COMMERCE_GOOGLE` | Commerce | unset | Set `'true'` (HTTPS origin only) to enable Google OpenID Connect |
| `STARTER_COMMERCE_EMAIL` | Commerce Mail | unset | Set `'true'` to bind **Cloudflare Email Service** (`COMMERCE_EMAIL`, **recommended default**) |
| `STARTER_COMMERCE_MAIL_PROVIDER` | Commerce Mail | auto | Optional explicit selector: `cloudflare` \| `resend` \| `smtp_relay`. Setting `cloudflare` also binds `COMMERCE_EMAIL` symmetrically |
| `STARTER_COMMERCE_RESEND` | Commerce Mail | unset | Set `'true'` to enable Resend HTTP API (`COMMERCE_RESEND_API_KEY`) |
| `STARTER_COMMERCE_SMTP_RELAY` | Commerce Mail | unset | Set `'true'` to enable HTTPS SMTP Relay (`COMMERCE_SMTP_RELAY_URL`; add `STARTER_COMMERCE_SMTP_RELAY_AUTH=true` for bearer token) |
| `STARTER_COMMERCE_REVIEW` | Commerce | unset | Set `'true'` to bind `COMMERCE_REVIEW_OWNER` for `/owner/directory` review queue |
| `STARTER_COMMERCE_CATALOG` | Commerce | auto | Automatically bound when any payment provider flag is enabled; set `'true'` to force catalog binding |
| `STARTER_WAFFO_ENABLED` / `..._KEEP_EXISTING` / `STARTER_WAFFO_CUSTOM_WEBHOOK_KEY` | Payments · Waffo | unset | Enable Waffo Pancake for new checkouts / retain existing / bind custom `WAFFO_WEBHOOK_PUBLIC_KEY` |
| `STARTER_DODO_ENABLED` / `..._KEEP_EXISTING` | Payments · Dodo | unset | Enable Dodo Payments for new checkouts / retain webhook & portal access |
| `STARTER_STRIPE_ENABLED` / `..._KEEP_EXISTING` | Payments · Stripe | unset | Enable Stripe for new checkouts / retain webhook & portal access when retiring |

---

## 3. Runtime Secrets (`--secrets-file`), Text Bindings, Resource Bindings & Custom Extensions

> **Strict `validateSecrets()` rule (`template/scripts/deployment.mjs`)**: `--secrets-file` may **only** contain secret keys actually declared in the compiled `.cloudflare/output/v1/workers/default/worker.config.json` manifest — passing undeclared keys such as `SITE_URL`, `MEDIA_TEXT_PROVIDER`, `RATE_LIMIT_MCP_MAX`, or `SANDBOX_IMAGE` fails deployment with `Remove undeclared keys from --secrets-file.`. Run `pnpm run deploy:check` to inspect the exact secret names required by your current build.

### 3.1 Declared Runtime Secrets (Eligible for `--secrets-file` / `.dev.vars`)

| Secret Key | When Declared in `worker.config.json` | Notes |
| --- | --- | --- |
| `DEMO_ACCESS_CODE` & `SESSION_SECRET` | **Always (default first deploy)** | Required on every default build (independent random strings: 24+ / 32+ chars) |
| `VERSION_READ_TOKEN` | Only when `site.config.json` sets `testProtection: true` | 32+ char bearer token for protected `/api/version` inspection |
| `TURNSTILE_SECRET_KEY` | When `STARTER_TURNSTILE_SITE_KEY` is set at build time | Cloudflare Turnstile secret for canonical `siteverify` (10s timeout, strict `action`/`hostname`) |
| `BF16_API_KEY` | When Live Media uses default `textProvider: 'bf16'` with `units['launch-assistant']` or `units['agent-api']` | [BF16.ai](https://bf16.ai) (billing and promotions follow BF16.ai's own terms) |
| `OPENROUTER_API_KEY` | Only when Live Media sets `media.textProvider: 'openrouter'` (+ explicit `media.openrouterModel`) with `units['launch-assistant']` or `units['agent-api']` | Built-in OpenRouter text alternative (replaces `BF16_API_KEY`; standard Commerce live media only — blocked in Owner Studio and `acceptanceOnly` mode) |
| `EVOLINK_API_KEY` | When Live Media is built with `units['launch-assistant']`, `image`, `video`, or `tts` | [EvoLink](https://evolink.ai) |
| `MEDIA_ACCEPTANCE_SUBJECT_HASH` / `MEDIA_ACCEPTANCE_TASK_KEY` / `MEDIA_ACCEPTANCE_QUOTE` | Only when `media.acceptanceOnly: true` in `site.config.json` | Single-shot acceptance gate secrets (`template/media/config.ts`) |
| `MEDIA_OWNER_LOGIN_HASH` | Owner studio mode (`pnpm media:owner`) | 64-hex SHA-256 hash managed automatically by `pnpm media:owner` |
| `COMMERCE_AUTH_SECRET` | When `STARTER_COMMERCE_ACTIVE=true` | Required 32+ char HMAC signing secret |
| `COMMERCE_GOOGLE_ID` | When `STARTER_COMMERCE_GOOGLE_ONE_TAP=true` | Public Web client ID with an authorized JavaScript origin in Google Cloud. One Tap alone needs no client secret |
| `COMMERCE_GOOGLE_ID` / `COMMERCE_GOOGLE_SECRET` | When `STARTER_COMMERCE_GOOGLE=true` | Google OAuth credentials (callback `<origin>/api/commerce/google/callback`) |
| `COMMERCE_REVIEW_OWNER` | When `STARTER_COMMERCE_REVIEW=true` | Authorized owner email for `/owner/directory` review & audit actions |
| `COMMERCE_CATALOG` | When any payment provider or `STARTER_COMMERCE_CATALOG=true` is enabled | JSON catalog defining `defaultProvider`, per-SKU `provider`, `kind` (`subscription` \| `pack` \| `feature`), `amount`, `units`, and `refs` |
| `COMMERCE_EMAIL_FROM` / `COMMERCE_RESEND_API_KEY` / `COMMERCE_SMTP_RELAY_URL` / `COMMERCE_SMTP_RELAY_TOKEN` | According to enabled mail flags (`STARTER_COMMERCE_EMAIL` / `RESEND` / `SMTP_RELAY`) | `COMMERCE_EMAIL_FROM` required for any mail channel; Resend/SMTP secrets only when those flags are enabled |
| `WAFFO_MERCHANT_ID` / `WAFFO_PRIVATE_KEY` / `WAFFO_STORE_ID` / `WAFFO_WEBHOOK_PUBLIC_KEY` | When `STARTER_WAFFO_ENABLED=true` (custom key requires `_CUSTOM_WEBHOOK_KEY=true`) | [Waffo Pancake](https://waffo.ai); webhook: `/api/commerce/webhooks/waffo` |
| `DODO_API_KEY` / `DODO_WEBHOOK_SECRET` / `DODO_BUSINESS_ID` | When `STARTER_DODO_ENABLED=true` (or `_KEEP_EXISTING`) | [Dodo Payments](https://dodopayments.com); webhook: `/api/commerce/webhooks/dodo` |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | When `STARTER_STRIPE_ENABLED=true` (or `_KEEP_EXISTING`) | Webhook endpoint: `/api/commerce/webhooks/stripe` |
| `A7S_OWNER_EMAIL` | Whenever `analyticsAdmin.enabled: true` (even if `read: false`) | Single authorized owner email for `/admin` (`template/src/admin/bindings.ts`) |
| `A7S_STATS_API_KEY` | Only when `analyticsAdmin.enabled: true` **and** `analyticsAdmin.read: true` | Workspace-wide read-only Stats API secret (alongside text bindings `A7S_SITE_ID`, `A7S_LIVE_VERIFIED_FROM`) |

### 3.2 Compiled Text Bindings & `site.config.json` Switches (Not in `--secrets-file`)

| Binding / Config | Source | Notes |
| --- | --- | --- |
| `SITE_URL` | `site.config.json` (`seo.siteUrl`) | Compiled as text binding for `/robots.txt` and `/sitemap.xml` |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_HOSTNAMES` | Build-time `STARTER_TURNSTILE_*` | Compiled as text bindings (omitted when `officialDemo: true`) |
| `publicAgentGuide` (`site.config.json`) | `false` by default | Publishes anonymous `GET /agent.md` capability discovery |
| `media.external` (`site.config.json`) | `false` by default | Enables **`POST /api/v1/media/tasks`** (prefix `/api/v1/media/*`) and Streamable HTTP `POST /mcp` (requires `media` + `agent-api`, active Commerce, and scoped `/account/apikeys`; legacy `/account#keys` redirects automatically) |
| `media.rendererPoolSize` (`site.config.json`) | `4` (max `32`) | Cloudflare Containers `MEDIA_RENDERER` pool concurrency |

### 3.3 Cloudflare Resource Bindings (Declared in `cloudflare.config.ts`)

| Binding | Type | Notes |
| --- | --- | --- |
| `COMMERCE_DB` / `MEDIA_OWNER_DB` / `RATE_LIMIT_DB` / `WAITLIST_DB` | D1 Database | Keep Owner and Commerce in separate D1 databases; bind `WAITLIST_DB` (or `COMMERCE_DB`) in production for `/waitlist` |
| `MEDIA_BUCKET` | Private R2 | User-scoped private uploads & generated deliverables |
| `COMMERCE_EMAIL` | Cloudflare Email Service | Default mail binding via `STARTER_COMMERCE_EMAIL=true` or `STARTER_COMMERCE_MAIL_PROVIDER=cloudflare` |
| `MEDIA_RENDERER` / `MEDIA_QUEUE` | Containers DO + Queue | Provisioned when Live Media + `launch-assistant` is enabled |

### 3.4 Optional Extension Env Vars (Declare Explicitly in `cloudflare.config.ts` Before Using in Production)

> **Recommended Providers (Built-In Defaults, Zero Lock-In)**: By default for undecided modalities, use the built-in defaults **BF16.ai** for text/reasoning (`https://api.bf16.ai/v1` OpenAI / `https://api.bf16.ai` Anthropic; built-in `BF16_BASE_URL` origin-only `https://api.bf16.ai`; live models `GET https://api.bf16.ai/v1/models`; docs `https://bf16.ai/llms.txt`; official MCP `npx -y bf16-mcp-server`) and **EvoLink** for multimodal image/video/audio (`https://api.evolink.ai`; live pricing `https://api.evolink.ai/web/api/models/pricing`, `https://evolink.ai/llms.txt`, `https://evolink.ai/docs/llms.txt`, `GET https://direct.evolink.ai/v1/models`; official remote MCP `https://mcp.evolink.ai/mcp` or stdio `npx -y @evolinkai/mcp`). **OpenRouter** (`media.textProvider: "openrouter"`, `media.openrouterModel`, `OPENROUTER_API_KEY`) is built in for standard Commerce text generation, and **fal.ai** or other vendors can be plugged in via `ProviderRegistry` (see [`START.md` Section 8](../START.md#8-live-ai-providers-official-mcp-discovery-owner-studio-and-serverless-containers)).

The optional runtime overrides below work in local `.dev.vars` or when you explicitly add matching `bindings.text(...)` / `bindings.secret()` / DO bindings to `cloudflare.config.ts` (never place undeclared keys in `--secrets-file`):

| Variable | Default | Notes |
| --- | --- | --- |
| `BF16_BASE_URL` / `BF16_MODEL` | `https://api.bf16.ai` / `deepseek/deepseek-v4.1-flash-uncensored` | OpenAI/Anthropic-compatible endpoint & default LLM (locked in owner mode) |
| `EVOLINK_BASE_URL` | `https://api.evolink.ai` | Multimodal gateway URL (locked in owner mode) |
| `MEDIA_TEXT_PROVIDER` / `MEDIA_IMAGE_PROVIDER` / `MEDIA_VIDEO_PROVIDER` / `MEDIA_TTS_PROVIDER` | `bf16` / `evolink` | Strategy keys in `src/media/ai/registry.ts` (`ProviderRegistry`; default models: `doubao-seedream-5.0-flash`, `wan2.6-text-to-video`, `qwen-audio-3.1-tts-flash` / owner `doubao-seed-audio-1-0`) |
| `RATE_LIMIT_{SESSION,OWNER_SESSION,MEDIA_API,MCP,WAITLIST}_{MAX,WINDOW}` | `20/60`, `10/60`, `60/60`, `60/60`, `5/60` | Per-bucket sliding-window overrides |
| `WAITLIST_ALLOW_MEMORY_PREVIEW` | loopback only | Optional local preview fallback when no D1 is bound |
| `SANDBOX_IMAGE` / `SANDBOX_SESSION_ID` / `SANDBOX_RUNNER_TOKEN` / `SANDBOX_CONTAINER` | `docker.io/cloudflare/sandbox:latest` / `default` / dry-run | Optional `--add sandbox` caller-side bindings; requires deploying a companion `@cloudflare/sandbox` Durable Object runner (see `sandbox/runner-do.example.ts`) for live execution |
| `RUNTIME_CONFIG_MASTER_KEY` | unset | Optional `v1.2.0` master secret (>=32 chars / 32-byte hex) for AES-256-GCM encrypted D1 runtime settings and encrypted admin/support values |
| `ADMIN_AGENT_ENABLED` | `'true'` | Optional `v1.2.0` kill-switch (`'false'` disables `/api/owner/agent/mcp` and Admin Agent control plane; build-time `STARTER_ADMIN_AGENT_ENABLED=false`) |
| `COMMERCE_REDEEM_ENABLED` | `'false'` | Optional `v1.2.0` storefront redeem-code toggle (also configurable at build time via `STARTER_COMMERCE_REDEEM=true` or dynamically in Admin Settings) |
| `COMMERCE_COOKIE_PREFIX` | derived | Optional `v1.2.0` white-label session cookie prefix override (preserves legacy `starter_account` fallback) |
| `BRAND_NAME` / `BRAND_LOGO_URL` / `SUPPORT_EMAIL` | unset | Optional `v1.2.0` white-label branding and transactional support identity (`BRAND_LOGO_URL` allows PNG/WebP only) |
| `SUPPORT_CHAT_PROVIDER` / `CRISP_WEBSITE_ID` / `TAWK_PROPERTY_ID` | `'none'` / unset | Optional `v1.2.0` live-chat widget provider (`none` \| `crisp` \| `tawk`) and corresponding site/property identifier |
| `OPS_NOTIFY_DISCORD_WEBHOOK_URL` | unset | Optional `v1.2.0` Discord webhook URL for rich embed operational alerts (also configurable encrypted in Admin Settings) |
| `COMMERCE_CF_EMAIL_ACCOUNT_ID` | unset | Optional `v1.3.0` 32-hex Cloudflare Account ID for Email Sending REST API fallback (pair with `COMMERCE_CF_EMAIL_API_TOKEN`) |
| `COMMERCE_CF_EMAIL_API_TOKEN` | unset | Optional `v1.3.0` least-privilege Cloudflare API token (`Account · Email Sending · Edit` only; never reuse `CLOUDFLARE_API_TOKEN`) |
| `EMAIL_ALIAS_NORMALIZATION_ENABLED` | `true` | Optional `v1.3.0` whitelist email alias normalization (`gmail.com`/`googlemail.com` dots + `+tag` folding; preserves legacy `login_hash` rows) |
| `AUTH_BLOCKED_EMAIL_DOMAINS` | unset | Optional `v1.3.0` comma-separated extra disposable domains blocked from claiming signup bonuses (never blocks paid checkout) |
| `SIGNUP_BONUS_ENABLED` | `false` | Optional `v1.3.0` opt-in one-time welcome credit grant committed atomically upon email verification |
| `SIGNUP_BONUS_CREDITS` | `20` | Optional `v1.3.0` credits granted per verified canonical email identity |
| `SIGNUP_BONUS_EXPIRY_DAYS` | `30` | Optional `v1.3.0` expiration window in days for welcome bonus credit batches |
| `SIGNUP_BONUS_DAILY_CAP` | `200` | Optional `v1.3.0` UTC daily cap on welcome bonus grants (`0` disables the cap) |
| `CRISP_IDENTITY_SECRET` | unset | Optional `v1.3.0` Crisp HMAC-SHA256 secret (minted only for verified real sessions, never during View-As) |
| `TAWK_API_KEY` | unset | Optional `v1.3.0` Tawk.to Secure Mode HMAC key (minted only for verified real sessions, never during View-As) |

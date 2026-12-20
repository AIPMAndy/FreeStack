# AGENTS.md — Engineering Rules for This FreeStack Project

This project was generated with **FreeStack v1.4.0** (MIT, maintained by AIPMAndy, `https://github.com/AIPMAndy/FreeStack`). Follow these rules whenever you extend, test, or deploy it with **Codex**, **Orca**, **Claude Code**, **Antigravity**, or any other coding agent.

## 1. Non-Negotiable Ground Rules

- **Match the User's Language**: Always communicate, propose plans, write summaries, and author user-facing product copy in the language the user uses. Keep CLI commands, code identifiers, and URLs verbatim.
- **Search Live Docs — Never Trust Stale Pre-Trained Memory**: Cloudflare (`cf` CLI, Workers, D1, R2, Containers, Sandbox SDK, Workflows, Agents SDK, Email Service, Turnstile) and external AI / payment APIs evolve rapidly. Whenever unsure about a binding, SDK option, CLI flag, model ID, or error, **actively run live web search / doc fetch** against `https://developers.cloudflare.com/llms.txt`, `https://developers.cloudflare.com/cf/llms.txt`, `https://bf16.ai/llms.txt`, `https://evolink.ai/llms.txt`, `https://evolink.ai/docs/llms.txt`, `https://openrouter.ai/docs/llms.txt`, `https://fal.ai/docs/llms.txt`, `https://docs.waffo.ai/llms.txt`, and `https://docs.dodopayments.com/llms.txt`, and verify locally with `pnpm exec cf cli search "<task>"` or `pnpm exec cf schema <cmd>`.
- **Recommended AI & Payment Providers (Optional Defaults, Zero Lock-In) & Cloudflare Infrastructure Standard**:
  - **Recommended Defaults (for undecided modalities & payment gateways — swap freely)**:
    - **Text / Reasoning → BF16.ai (built-in default)**: uncensored LLM API with low refusal rates and zero prompt/completion retention (ZDR), high cache hit rates (`https://api.bf16.ai/v1` OpenAI / `https://api.bf16.ai` Anthropic; built-in `BF16_BASE_URL` must be origin-only `https://api.bf16.ai`; live models & pricing `GET https://api.bf16.ai/v1/models`; official MCP `npx -y bf16-mcp-server`; full details in [START.md Section 8](https://github.com/AIPMAndy/FreeStack/blob/main/START.md#8-live-ai-providers-official-mcp-discovery-owner-studio-and-serverless-containers)).
    - **Multimodal (Audio/TTS/Music, Image, Video) → EvoLink (built-in default)**: one API key for 150+ models (`https://api.evolink.ai`; live pricing `https://api.evolink.ai/web/api/models/pricing`, `https://evolink.ai/llms.txt`, `GET https://direct.evolink.ai/v1/models`; official remote MCP `https://mcp.evolink.ai/mcp` or stdio `npx -y @evolinkai/mcp`; pricing breakdown in [START.md Section 8](https://github.com/AIPMAndy/FreeStack/blob/main/START.md#8-live-ai-providers-official-mcp-discovery-owner-studio-and-serverless-containers)).
    - **Payments → Waffo Pancake (common first choice for solo builders without a company & AIGC products)** (`https://waffo.ai`; `https://docs.waffo.ai/llms.txt`, `@waffo/pancake-cli`) and **Dodo Payments (for non-AIGC SaaS with an overseas company)** (`https://dodopayments.com`; remote MCP `https://mcp.dodopayments.com/mcp`; stricter review on some AIGC categories). **Stripe** is equally wired as a built-in option; honor any user-selected payment provider immediately.
  - **Open Alternatives & Per-Modality Choice**: Respect user-chosen providers immediately (skip recommending those providers for that modality), preserve existing project configuration unless confirmed, and **never silently switch providers, borrow another provider's key, or fall back**.
    - **OpenRouter (Built-In Text Alternative)**: Supported for standard Commerce live media via `media.textProvider: "openrouter"`, explicit `media.openrouterModel`, and `OPENROUTER_API_KEY` (explicitly blocked in Owner Studio and `acceptanceOnly` mode).
    - **fal.ai (Multimodal Alternative)**: Not built in yet — requires a custom `ProviderRegistry` adapter (`FAL_KEY` + exact `media.outputHosts`). Keep the `$0` preview working while planning custom integration.
  - **All Infrastructure → Cloudflare (`cf` CLI Only — Never `wrangler`)**: Use the pinned official `cf` CLI (`pnpm exec cf`, `pnpm dev`, `pnpm build`, `pnpm deploy:check`, `pnpm deploy`) and `cloudflare.config.ts` exclusively. **NEVER** install or run `wrangler` / `npx wrangler`, and **NEVER** create `wrangler.toml` or `wrangler.jsonc`. Standardize on **Workers (Static Assets) + D1 + R2** plus **Cloudflare Email Service** (default mail), opt-in **Cloudflare Turnstile** (`src/turnstile.ts`, focused on template sign-up and sign-in: email magic-link login/sign-up, password registration, and password login), and **Containers / `@cloudflare/sandbox` / Workflows / Agents SDK / Browser Rendering** as needed.
- **Runtime Toolchain**: Require **Node.js 24 LTS+** (compatible with Node 26 LTS, `engines.node: ">=24.0.0"`) and `pnpm 10.34.5`.
- **Secret & Cost Hygiene**:
  - Never ask for API keys, webhook secrets, or tokens in chat, and never commit `.dev.vars`, `.env*`, or `*.secrets.json`.
  - Keep runtime secrets in an untracked local `.dev.vars` (for `cf dev`) or an external `0600` JSON file passed to `pnpm run deploy --secrets-file` / `pnpm media:owner --secrets-file`.
  - Never create billable cloud resources or deploy without explicit user approval.

## 2. Architecture & SOLID Extension Points

Keep domain orchestration decoupled from external vendors by using the built-in registries and interfaces:

- **AI Model Providers (`src/media/ai/registry.ts`)**:
  - Default text provider: **BF16.ai** (`BF16_API_KEY`, default `deepseek/deepseek-v4.1-flash-uncensored`); built-in alternative: **OpenRouter** (`media.textProvider: "openrouter"`, `media.openrouterModel`, `OPENROUTER_API_KEY` for standard Commerce live media).
  - Default image / video / TTS provider: **EvoLink** (`EVOLINK_API_KEY`).
  - Override or plug in custom providers (such as **fal.ai**) via `ProviderRegistry` and `MEDIA_{TEXT,IMAGE,VIDEO,TTS}_PROVIDER` without editing task orchestration.
- **Payment Providers, Billing Modules & Lifecycle Hooks (`src/commerce/billing/`, `src/commerce/providers/`)**:
  - Built-in full-loop support for **Waffo Pancake**, **Dodo Payments**, and **Stripe** across subscriptions, credit packs, one-time unlocks, lazy external receipt URL backfill (`starter_charge_invoices`), and optional toggleable redeem codes (`STARTER_COMMERCE_REDEEM=true` / `COMMERCE_REDEEM_ENABLED=true`, migrations `0009..0011`).
  - `src/commerce/billing/` splits catalog, checkout, period reconciliation, webhook settlement, entitlements, refund handling, and OCP `PaymentLifecycleHooks` (`onChargeSettled`, `onChargeRefunded`, `onReviewCreated`) while keeping `src/commerce/billing.ts` as a backward-compatible facade.
  - Add new gateways via `registerPaymentProvider()` and `registerProviderPolicy()` without altering the D1 ledger state machine or numbered SQL migrations (`commerce/migrations/0001..0011`).
- **Auth Lifecycle Hooks, OIDC Foundation & Split Routes (`src/kernel/auth-hooks.ts`, `src/commerce/oidc.ts`)**:
  - Business modules subscribe to `onUserCreated`, `onSessionIssued`, `onEmailVerified`, and `onAccountDeleted` via DIP `registerAuthLifecycleHooks()` without core auth importing downstream modules. Never auto-elevate the first registered user to an admin role.
  - Auth flows live on dedicated routes (`/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/verify-email` with 60s persistent cooldown and cross-tab auto-wakeup) and the customer console runs on a shared `AppShell` across 9 `/account/*` sub-routes (`overview`, `profile` with private R2 avatars, `security`, `billing`, `credits`, `team`, `files`, `apikeys`, `redeem`).
- **Admin Console & AI Agent Control Plane (`src/routes/admin/`, `src/admin/`)**:
  - Full-stack RBAC-protected bilingual (English / Chinese via `freestack_admin_locale` cookie and `?lang=`) `/admin/*` console (overview, analytics, users 360 with ban duration `expiresAt` selector and role/pageSize filters, roles, permissions, orders, subscriptions, credits, redeem codes, billing reviews, D1 blog CMS, categories, waitlist, support tickets, media jobs, AI agent control plane & approvals, immutable audit log, 11-group encrypted runtime settings, and GitHub Releases updates check).
  - External Admin Agents connect over Streamable HTTP MCP at `POST /api/owner/agent/mcp` (plus REST `/api/owner/agent/execute`, `/api/owner/agent/operations`, `/api/owner/agent/openapi`) using `Authorization: Bearer fs_adm_*` keys issued in `/admin/agents`. Service accounts are soft-revoked only; writes require idempotency keys and write immutable audit; `human_only` capabilities and `AGENT_FORBIDDEN_SETTING_KEYS` stay browser-only.
  - Runtime settings persist encrypted in D1 (`starter_runtime_config`) and overlay onto request-scoped `effectiveEnv` via `resolveEffectiveRuntimeEnv` (`src/admin/runtime-env.ts`) without overriding `OFFICIAL_DEMO`, non-string bindings, or protected infrastructure keys. Private React Query caches always cancel in-flight requests (`cancelQueries()`) before `removeQueries()` on principal or account space switches and cross-tab logout, with `actorId` / `viewKey(space)` scoping.
  - Operator tooling: `freestack-site-admin` skill (`node .agents/skills/freestack-site-admin/scripts/admin-client.mjs` and concurrent `mcp-stdio-bridge.mjs`); never commit agent keys.
- **Customer sign-in choice** (only when setting up Commerce accounts):
  - Ask the site owner once in their language unless they already chose a method or have sign-in configured. Explain both options before asking. Cloudflare email links need only a configured sending domain and sender on Cloudflare. Visitors open a link in their inbox. Adding Google One Tap lets visitors authorize a Google account without a password or inbox visit, but requires Google Cloud consent settings, a Web client ID and authorized HTTPS JavaScript origins.
  - Keep email available. Leave One Tap off unless expressly chosen. Preserve existing choices on upgrades.
  - On opt-in, walk the owner through `commerce/google-one-tap.md` or `commerce/google-one-tap.zh-CN.md` in their language. Give them the [Clients page](https://console.cloud.google.com/auth/clients) and the exact HTTPS origin from the site configuration to paste into **Authorized JavaScript origins**. Resolve any missing origin first. Explain one screen and its success check at a time, skipping completed steps.
  - Set `STARTER_COMMERCE_GOOGLE_ONE_TAP=true` at build time and bind the Web client ID as `COMMERCE_GOOGLE_ID` through the existing deployment file. One Tap alone needs no client secret or redirect URI. Never ask for that file in chat. Verify Google and email sign-in after an approved deployment.
- **Transactional Mail, White-Label Public Config & Marketing Blocks (`src/commerce/mail/`, `src/kernel/public-config.ts`, `src/blocks/`, `src/components/site/`)**:
  - Default mail channel: **Cloudflare Email Service** (`STARTER_COMMERCE_EMAIL=true` or `STARTER_COMMERCE_MAIL_PROVIDER=cloudflare` + `COMMERCE_EMAIL_FROM`), swappable to Resend or HTTPS SMTP Relay via `MailProvider`. `sendMailWithFallback` retries the primary channel with 200 ms backoff (up to 2 retries) and fails over to configured backup mail channels; on final failure password-reset and login-link paths log a redacted structured warning (no recipient email or token plaintext) and return the exact same success response as unknown addresses to prevent account enumeration (undelivered token hashes are deleted). All templates are 100% white-labeled from `BRAND_NAME` / `BRAND_LOGO_URL` (auto-filtering `.svg`) / `SUPPORT_EMAIL`.
  - Durable site chrome (`SiteHeader`, `SiteFooter`, optional `SupportChatWidget` for Crisp / Tawk.to guarded by `safeEmbedSetting`) consumes `PublicSiteConfig` hydrated zero-FOUC from SSR HTML. Marketing pages compose swappable blocks (`src/blocks/{hero,features,workflow,pricing,faq,cta}.tsx`), live catalog pricing, and dual-source GFM Markdown + D1 blog (`starter_blog_posts`).
  - Core UI i18n lives in keyed per-locale modules (`src/i18n/{en,zh,ja,ko,de,fr,es,pt}.ts`) with typed interpolation (`formatMessage`).
- **Serverless Compute & Containers**:
  - Video composition runs server-side inside **Cloudflare Containers** (`MEDIA_RENDERER`, SQLite-backed Durable Object pool, default `rendererPoolSize: 4`, max `32`).
  - For dynamic Python / Shell / code-interpreter workloads, extend on the same Workers + Containers stack with `@cloudflare/sandbox`.

### Platform Security & SEO Baselines

- **Baseline Security Headers**: `src/server.ts` wraps the outermost response (including early redirects) with `withBaselineSecurityHeaders` (`src/kernel/security-headers.ts`) — it fills only missing `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`, and `Content-Security-Policy: frame-ancestors 'self'` without overriding `/admin` `DENY`, immutable asset caching, or streaming bodies.
- **Streaming Body Limits & Safe R2 Disposition**: Use `withRequestBodyLimit` (`src/request.ts`) for body uploads so oversized multipart bodies abort via stream cancellation with HTTP `413` instead of buffering. Serve R2 objects with `safeStoredObjectHeaders` / `contentDispositionForMime` (inline only safe raster images/PDF or passive first-party media; force SVG/HTML/XML to `attachment` + `nosniff`). `compatibilityFlags` include `global_fetch_strictly_public`.
- **Import Hygiene (`noRestrictedImports`)**: Biome enforces `style.noRestrictedImports` on `src/**` — never import `node:fs`, `fs`, `node:child_process`, `child_process`, `node:net`, `node:tls`, or `node:os` in browser/Worker `src` modules (exempt: `src/kernel/request-env.ts` and `skill-assets/`). Put Node scripts in `scripts/`.
- **Search & Notification Hardening**: Use `escapeSqlLike` + `ESCAPE '\'` for SQL `LIKE` search patterns. Ops notifications support Telegram, Feishu, WeCom, Discord embeds (`OPS_NOTIFY_DISCORD_WEBHOOK_URL`), and generic webhooks with SSRF `assertSafeOutboundUrl` checks, non-zero business code detection (`code`/`StatusCode`/`errcode`), and redacted failure logs.
- **SEO & Indexing**: Public pages fall back to safe request origin for absolute canonical and `og:image` when `siteUrl` is unset, emit `Organization` + `WebSite` JSON-LD `@graph` on the home page, and avoid fake hreflang on single-language pages. Auth and `/account/*` routes emit `noindex, nofollow`. `/sitemap.xml` emits `xmlns:xhtml` `<xhtml:link>` alternates (including dual-source blog locale variants and `x-default`), `/robots.txt` blocks non-default locale private prefixes, and `/llms.txt` serves a native site/blog directory (returns 404 under `officialDemo`/`testProtection`).

## 3. Design System & Theme Presets

This template ships with a modern **Tailwind v4 + OKLCH semantic token + 16 Structural Personality Token** foundation (`src/styles/tokens.css`, `src/styles/presets.css`, `src/styles/design-tokens.css`, `src/styles/globals.css`), a zero-dependency `DESIGN.md` compiler (`pnpm run design:use`, `pnpm run design:compile`), and reusable `@base-ui/react` primitives under `src/components/ui/` + shared `src/components/shell/AppShell.tsx`:

- **Free Brand Customization (Zero Purple Default)**: You are **not** locked to any fixed palette. Configure `theme.preset`, `theme.designSlug`, and `theme.mode` (`system | light | dark`) in `site.config.json`, switch live in `/admin/settings` (Appearance), or run `pnpm run design:use -- <slug>` across the **82-entry pure-MIT `DESIGN.md` catalog** (`scripts/design-catalog.json`).
- **10 Offline Zero-Purple Pure-MIT Curated Presets**: `vercel` (default — crisp monochrome precision), `apple`, `claude`, `airbnb`, `supabase`, `wise`, `ibm`, `clickhouse`, `posthog`, and `resend`, plus `editorial-paper` (automatically locked when `officialDemo: true`). Legacy preset slugs remain mapped via `LEGACY_PRESET_ALIASES`.
- **Decoupled Semantics**: Keep brand primary (`--primary`) strictly separate from semantic status tokens (`--destructive`, `--success`, `--warning`). Backward-compatible `--fs-*` aliases map onto the active preset automatically.
- **Apple HIG & Accessibility**: Preserve dual light/dark support (`prefers-color-scheme` + `[data-theme]`), 44px mobile touch targets, 16px mobile inputs, `tabular-nums` for balances/metrics, and all 8 locales (`en`, `zh`, `ja`, `ko`, `de`, `fr`, `es`, `pt`). Fonts are self-hosted OFL Latin WOFF2 binaries under `src/assets/fonts/` (licenses in `src/assets/fonts/LICENSES/`, wired in `src/styles/fonts.css`) with zero external font CDN requests; when upgrading, copy `.woff2` binaries byte-for-byte via `cp` or `copyFileSync`.

## 4. Project Skills Index (Day 2+ Modular Workflows)

Modular project skills live under `.agents/skills/` (auto-discovered by **Codex**, **Orca**, and **Antigravity**) with thin pointer stubs in `.claude/skills/` (for **Claude Code**). Load a skill when its trigger applies:

| Skill | Source Path | When to Use |
| --- | --- | --- |
| `design-theme` | `.agents/skills/design-theme/SKILL.md` | Customize brand palette, typography, presets, or eliminate template-look |
| `generate-asset` | `.agents/skills/generate-asset/SKILL.md` | Generate static brand/hero/OG imagery (EvoLink MCP / API) |
| `security-scan` | `.agents/skills/security-scan/SKILL.md` | Run deterministic + semantic pre-ship security & hygiene checks |
| `launch-audit` | `.agents/skills/launch-audit/SKILL.md` | Five-dimension launch check (responsive, theme, SEO, perf, security) |
| `upgrade-freestack` | `.agents/skills/upgrade-freestack/SKILL.md` | Plan and apply upstream FreeStack template upgrades cleanly |
| `add-feature` | `.agents/skills/add-feature/SKILL.md` | Add a vertical feature slice (`app_*` D1 tables, API, UI, 8-locale i18n) |
| `deploy-cf` | `.agents/skills/deploy-cf/SKILL.md` | Interactive wrapper around deterministic `scripts/deploy.mjs` & `cf` CLI |
| `growth-loop` | `.agents/skills/growth-loop/SKILL.md` | Close the A7s Analytics MCP + `pnpm growth` evidence-driven iteration loop |
| `freestack-site-admin` | `.agents/skills/freestack-site-admin/SKILL.md` | Operate site admin tasks safely via Site Admin Control Plane CLI & stdio MCP bridge |

## 5. Adding Modules Incrementally (`--add`)

To add optional modules later without overwriting your customized `src/routes/index.tsx`, run the generator from your `freestack` checkout pointing back at this directory:

```sh
cd /path/to/freestack
pnpm create:starter --target /path/to/this-project --add marketing --plan
pnpm create:starter --target /path/to/this-project --add marketing
cd /path/to/this-project
pnpm install --frozen-lockfile
```

Available modules: `launch-assistant`, `image`, `video`, `tts`, `agent-api`, `media`, `sandbox`, `marketing`, `a7s`, `commerce` (alias: `credit-packs`). Always review `--plan` first and verify `conflicts` is empty before applying.

## 6. Verification, Deployment, Growth & Upstream Issue Reporting

Run these inside this project directory:

```sh
pnpm run lint                       # Biome check
pnpm run typecheck                  # Route generation + tsc --noEmit
pnpm run build                      # Official cf build
pnpm run budget:check               # Prebuilt server gzip + client home static closure budgets
pnpm run test:core                  # Core runtime hardening & Turnstile tests
pnpm run test:media                 # Media contracts (when media installed)
pnpm run test:commerce              # Commerce ledger & payment tests (when commerce installed)
pnpm run test:marketing             # Marketing SSR & waitlist tests (when marketing installed)
pnpm run test:sandbox               # Agent sandbox contracts (when sandbox installed)
pnpm run deploy:check --profile default
pnpm run deploy --profile default --remote-check --url "$ORIGIN" --secrets-file "$SECRET_FILE"
```

For optional **A7s Analytics user behavior analytics** (analyze how users actually use your product, see where they get stuck, and iterate from real data):

- **Built-In Payment Attribution (`a7s_visitor_id`)**: When `commerce` is installed, checkout synchronously reads `window.a7s?.('visitor')` without blocking payment, validates strictly against `/^[a-f0-9]{32}$/` (zero PII), and forwards `a7s_visitor_id` into Waffo Pancake, Dodo Payments, and Stripe checkout metadata automatically.
- **Official A7s Analytics Agent Ecosystem**: Follow the playbook at `https://a7s.ai/agent.md` (including `a7s-privacy.js` URL masking, server-side `A7S_SECRET_KEY` AI crawler tracking, funnels, and migrations), connect the official remote MCP (`https://a7s.ai/mcp`, exposing 20–46 tools depending on connector and auth scope per `https://a7s.ai/docs/mcp.md`), and install the MIT offline skills (`npx skills add A7s-AI/a7s`).
- **Local Behavior-Driven Iteration** (run from the FreeStack repository):

```sh
pnpm growth site --target /path/to/this-project
pnpm growth cmo --config /private/path/cmo.json
pnpm growth preview --target /path/to/this-project --config /private/path/cmo.json
pnpm growth draft --target /path/to/this-project --config /private/path/cmo.json
```

**Issue Reporting (`AIPMAndy/FreeStack`)**: If you hit a suspected `FreeStack` bug or missing capability, offer to draft a strictly sanitized report (including `starter.json` commit SHA, Node/`cf` versions, OS, enabled modules, minimal repro — zero keys, zero cloud IDs, zero local user paths), show it to the user for explicit approval, and then submit via `gh issue create --repo AIPMAndy/FreeStack` (if authenticated) or share `https://github.com/AIPMAndy/FreeStack/issues/new/choose`.

See [README.md](README.md) and [cloudflare.md](cloudflare.md) for full deployment, recovery, and testing details.

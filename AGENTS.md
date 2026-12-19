# AGENTS.md — Repository Engineering & Contribution Rules for FreeStack

This repository is **FreeStack** (MIT, maintained by AIPMAndy). These instructions apply to contributors and coding agents (**Codex**, **Orca**, **Claude Code**, **Antigravity**) working inside `freestack`.

> **Building a new product with FreeStack?** Read [START.md](START.md) (also published at `https://raw.githubusercontent.com/AIPMAndy/FreeStack/main/START.md`) instead of editing this generator repository directly.

## 1. Core Architectural Invariants

- **Search Live Docs — Never Trust Stale Pre-Trained Memory**: Whenever checking Cloudflare bindings, `cf` CLI syntax, Containers/Sandbox APIs, Turnstile, or external AI/payment/analytics SDKs, verify against live official docs (`https://developers.cloudflare.com/llms.txt`, `https://developers.cloudflare.com/cf/llms.txt`, `https://bf16.ai/llms.txt`, `https://evolink.ai/llms.txt`, `https://evolink.ai/docs/llms.txt`, `https://openrouter.ai/docs/llms.txt`, `https://fal.ai/docs/llms.txt`, `https://docs.waffo.ai/llms.txt`, `https://docs.dodopayments.com/llms.txt`, `https://a7s.ai/agent.md`, `https://a7s.ai/llms.txt`) and local `pnpm exec cf cli search` / `pnpm exec cf schema`.
- **Deep `a7s.ai` Growth & Revenue Attribution Invariants**:
  - Checkout in `modules/commerce/` non-blockingly reads `window.a7s?.('visitor')`, validates strictly against `/^[a-f0-9]{32}$/` (silently stripping PII/invalid values), and forwards `a7s_visitor_id` into Waffo Pancake, Dodo Payments, and Stripe metadata with zero schema changes.
  - `scripts/growth/tags.mjs` recognizes all 4 official scripts (`a7s.js`, `a7s-quality.js`, `a7s-privacy.js`, `a7s-quality-privacy.js`); agent growth setup integrates `https://a7s.ai/agent.md`, the remote MCP (`https://a7s.ai/mcp`, 20–46 tools by connector/auth scope per `https://a7s.ai/docs/mcp.md`), and `npx skills add A7s-AI/a7s`.
- **Recommended AI & Payment Providers (Optional Defaults, Zero Lock-In) & Cloudflare Infrastructure Standard**:
  - **Recommended Defaults (Undecided AI Modalities & Payment Gateways — swap freely)**:
    - **Text / Reasoning → BF16.ai (built-in default)**: dedicated uncensored LLM API with low refusal rates and zero prompt/completion retention (`https://api.bf16.ai/v1` OpenAI / `https://api.bf16.ai` Anthropic; built-in `BF16_BASE_URL` origin-only `https://api.bf16.ai`; live models & pricing `GET https://api.bf16.ai/v1/models`; official MCP `npx -y bf16-mcp-server`; full details in [START.md Section 8](START.md#8-live-ai-providers-official-mcp-discovery-owner-studio-and-serverless-containers)).
    - **Multimodal (Audio/TTS/Music, Image, Video) → EvoLink (built-in default)**: one API key for 150+ models (`https://api.evolink.ai`; live pricing `https://api.evolink.ai/web/api/models/pricing`, `https://evolink.ai/llms.txt`, `GET https://direct.evolink.ai/v1/models`; official MCP `https://mcp.evolink.ai/mcp` or `npx -y @evolinkai/mcp`; pricing breakdown in [START.md Section 8](START.md#8-live-ai-providers-official-mcp-discovery-owner-studio-and-serverless-containers)).
    - **Payments (Default for Solo Builders & AIGC) → Waffo Pancake**: no company entity required, AIGC-friendly, via `https://waffo.ai` (`https://docs.waffo.ai/llms.txt`, `@waffo/pancake-cli`).
    - **Payments (Non-AIGC Overseas Company SaaS) → Dodo Payments**: standard processing fees apply, via `https://dodopayments.com`, 40+ local methods (incl. WeChat Pay), official remote MCP `https://mcp.dodopayments.com/mcp` (`https://docs.dodopayments.com/llms.txt`); note stricter review on certain AIGC categories, so recommend Waffo Pancake first for AIGC.
    - **Stripe** remains fully wired as a built-in option; honor any user-selected payment provider immediately and never alter existing `defaultProvider` / SKU `provider` without approval.
  - **Open Alternatives & Isolation Rules**:
    - **OpenRouter (Built-In Text Alternative)**: `template/src/media/ai/openrouter-text.ts` registered as `'openrouter'` in `ProviderRegistry` for standard Commerce live media (`media.textProvider: 'openrouter'`, explicit `media.openrouterModel`, `OPENROUTER_API_KEY`; fixed `https://openrouter.ai/api/v1/chat/completions` without relaxing shared `secureOrigin()`; explicitly blocked in Owner Studio and `acceptanceOnly` mode; never borrows `BF16_API_KEY` or falls back).
    - **fal.ai (Multimodal Alternative — Custom Integration Required)**: Not built in yet; never silently switch providers or borrow another provider's key. Respect any user-selected provider per modality immediately.
  - **All Infrastructure → Cloudflare (`cf` CLI Only — Zero `wrangler`)**: Every template, module, and script must use the pinned official `cf` CLI (`cf@1.0.0`, `cloudflare.config.ts`). **NEVER** add `wrangler` to `package.json`, lockfiles, scripts, or generated output, and **NEVER** generate `wrangler.toml` or `wrangler.jsonc`. Core triad: **Cloudflare Workers (Static Assets) + D1 + R2**, plus default **Cloudflare Email**, opt-in **Turnstile** (`template/src/turnstile.ts`, focused on template sign-up and sign-in flows: email magic-link login/sign-up, password registration, and password login), and **Containers / `@cloudflare/sandbox` / Workflows / Agents SDK / Browser Rendering** as needed.
- **Runtime Requirement**: **Node.js 24 LTS+** (compatible with Node 26 LTS, `engines.node: ">=24.0.0"`) and `pnpm 10.34.5`.
- **Two-Layer On-Demand Modularity**:
  - **Layer 1 (`scripts/create.mjs`)**: 10 physical modules (`launch-assistant`, `image`, `video`, `tts`, `agent-api`, `media`, `sandbox`, `a7s`, `marketing`, `commerce` / `credit-packs`). Incremental `--add` must preserve user-customized `src/routes/index.tsx` and keep `base-upgrade.mjs` compatibility intact.
  - **Layer 2 (`modules/commerce/`)**: Feature flags control auth methods, teams, agent keys, mail channels, Turnstile bot protection, and payment providers without splitting the numbered migration chain (`0001..0008`).
- **Protect the Commerce Ledger**: Never modify existing numbered SQL migrations (`modules/commerce/commerce/migrations/0001..0008`) or break the atomic credit/billing invariants without matching regression tests.
- **SOLID Extension Points**:
  - AI providers: `template/src/media/ai/registry.ts` (`ProviderRegistry`)
  - Payments: `modules/commerce/src/commerce/providers/` (`registerPaymentProvider` / `registerProviderPolicy`)
  - Mail: `modules/commerce/src/commerce/mail/` (`MailProvider`, Cloudflare Email Service default)
- **Design System**: All UI tokens must use the `--a7s-*` namespace (light warm rice paper `#FAF8F3` + `#8F2429`; dark obsidian inkstone `#141311` + `#C94A4E`).

## 2. Canonical Documentation Rules

- `START.md` is the **single canonical agent onboarding guide** for products generated with FreeStack.
  - Every non-anchor link in `START.md` must be an absolute `https://` URL (repository links must use `https://github.com/AIPMAndy/FreeStack/blob/main/...` and point to existing files and headings).
- Never commit secrets, personal local paths, EXIF/XMP metadata in images, or unattributed third-party assets. Update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) whenever adding external assets or dependencies.

## 3. Repository Layout

- `.changesets/` & `CHANGELOG.md` — Changeset cards (`.changesets/*.md`) and the authoritative English release history consumed by tag-driven releases.
- `scripts/` — Generator CLI (`create.mjs`), base upgrade safety (`base-upgrade.mjs`), growth/CMO CLI (`growth.mjs`), release tooling (`scripts/release/`), and root test suites (`*.test.mjs`).
- `template/` — Base Cloudflare Workers + TanStack Start application template (including `template/AGENTS.md` and `template/CLAUDE.md` shipped into every generated project).
- `modules/commerce/` — Optional accounts, teams, credits ledger, multi-channel mail, and Waffo Pancake / Dodo Payments / Stripe payment integration.
- `modules/marketing/` — Optional 8-language `/landing`, `/pricing`, `/blog`, `/changelog`, and `/waitlist` shell.
- `guides/` & `docs/` — Installation, configuration, analytics admin, and growth/CMO guides.

## 4. Release & Changeset Workflow

- **When to add a changeset**: For any user-visible change (CLI, templates, modules, or public docs), add a Markdown card under `.changesets/<slug>.md` with YAML frontmatter (`type: breaking | feat | fix | docs` and `bump: major | minor | patch`). Skip changesets for internal-only refactors, test-only changes, or CI maintenance.
- **Writing rules**:
  - The first body line must be **exactly one plain-spoken, complete English sentence** ending with `.`, `!`, or `?` (validated via `Intl.Segmenter('en', { granularity: 'sentence' })`).
  - Leave a blank line before optional additional context, upgrade notes, or external contributor credit (`Thanks @handle (#12).`).
  - `type: breaking` requires `bump: major`, and any `bump: major` card is grouped under `### Breaking Changes`.
- **Cutting a release**:
  1. Preview with `pnpm release:prepare --dry-run`, then run `pnpm release:prepare` to consume `.changesets/*.md`, bump synchronized version files, and prepend `CHANGELOG.md`.
  2. Run `pnpm release:check && pnpm test` and the required Launch rendering check below before committing and pushing an annotated `vX.Y.Z` tag.
  3. Push the annotated `vX.Y.Z` tag and publish the GitHub Release notes extracted from `CHANGELOG.md` (`pnpm release:notes`) — there is no hosted-website deploy step.

## 5. Required Quality Gates

Before committing changes to `FreeStack`, verify:

```sh
# 1. Release consistency + root generator, doc link, and hardening tests
pnpm release:check && pnpm test

# 2. End-to-end generated full-module smoke test (in a disposable directory outside the repo)
# Both Launch renders require Python 3, ffprobe and FFmpeg with libass, libx264, libmp3lame and AAC.
node --test scripts/media-launch.integration.mjs
pnpm create:starter --target /tmp/fs-check --preset launch-assistant --add marketing,media,credit-packs,sandbox
(cd /tmp/fs-check && pnpm install --frozen-lockfile && pnpm run lint && pnpm typecheck && pnpm build && pnpm run test:core && pnpm run test:commerce && pnpm run test:marketing && pnpm run test:sandbox && STARTER_COMMERCE_FIXTURE="$PWD" pnpm run test:media && pnpm run deploy:check)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) for contribution and vulnerability disclosure workflows.

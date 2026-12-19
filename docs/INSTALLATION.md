# Installation & Incremental Setup

[简体中文](INSTALLATION.zh-CN.md) · [Agent Guide (`START.md`)](../START.md) · [Configuration Reference](CONFIGURATION.md)

This guide covers prerequisites, wish-driven vs. manual CLI scaffolding, two-layer on-demand module upgrades (`--add`), Cloudflare Containers vs. Docker-free workflows, starter budgets, and deployment recovery.

---

## Prerequisites

- **Node.js 24 LTS+** (compatible with Node 26 LTS; enforced via `engines.node: ">=24.0.0"`)
- **pnpm 10.34.5** (`corepack enable && corepack prepare pnpm@10.34.5 --activate`)
- **Official Cloudflare `cf` CLI** (pinned at `cf@1.0.0` in every generated project; invoke via `pnpm exec cf` or built-in npm scripts)
  - **Never** install or run `wrangler` / `npx wrangler`, and **never** create `wrangler.toml` or `wrangler.jsonc`.
- **Docker**: **Not required** for local preview, general web/SaaS apps, AI text/image/TTS tools, Commerce, Marketing, or external `/mcp` services. Local Docker Buildx (`linux/amd64`) is required only when the FFmpeg launch-film renderer (`media/Dockerfile`) is enabled and you perform a first-time local image build or modify `media/Dockerfile` locally (building in cloud CI or resuming an interrupted upload via `--resume-image-tag` requires no local Docker rebuild).

---

## Path A · Wish-Driven with a Coding Agent (Recommended)

Works best with **`GPT-6.3-Astra`** in **Codex** or **[Orca](https://orca.dev)** (also compatible with **Claude Code** and **Antigravity**):

```text
Please read https://raw.githubusercontent.com/AIPMAndy/FreeStack/main/START.md first, then turn “<your product idea>” into a production-ready product. Show me a preview first.
```

Your coding agent will:
1. Communicate in your language and clarify target user, core pain point, first interactive action, and launch modules.
2. Run `--plan` before writing files.
3. Launch a **$0 Docker-free local preview** via `pnpm dev` (`cf dev`).
4. Customize `src/routes/index.tsx` and routes into your real product while preserving built-in `AGENTS.md` / `CLAUDE.md` engineering rules.

---

## Path B · Manual CLI Scaffolding

### 1. Clone FreeStack

```sh
git clone --depth 1 --branch main https://github.com/AIPMAndy/FreeStack.git a7s-builder
cd a7s-builder
git rev-parse HEAD
```

### 2. Preview Your Plan and Generate

Always run `--plan` first to inspect `modules`, `wouldWrite`, and `conflicts`:

```sh
# Full launch-assistant preset (launch-assistant, image, video, tts, agent-api, media, a7s)
pnpm create:starter --target ../my-product --preset launch-assistant --plan
pnpm create:starter --target ../my-product --preset launch-assistant

# Or a focused Docker-free product (e.g., AI poster tool + marketing shell + accounts/billing)
pnpm create:starter --target ../my-product --modules image,marketing,commerce --plan
pnpm create:starter --target ../my-product --modules image,marketing,commerce

# Or infer modules automatically from a sanitized natural-language brief
pnpm create:starter --target ../my-product --brief ../brief.md --plan
pnpm create:starter --target ../my-product --brief ../brief.md
```

### 3. Install Dependencies & Start Local Preview ($0)

```sh
cd ../my-product
pnpm install --frozen-lockfile
pnpm dev
```

Open the printed local URL. Demo Mode uses prebuilt sample assets and costs **$0** with no API keys or cloud account required.

---

## Two-Layer On-Demand Architecture (`--add`)

### Layer 1: Adding Physical Modules Incrementally

Run `create:starter` from the `a7s-builder` directory targeting your existing generated project. **Customized `src/routes/index.tsx` files are automatically preserved.**

```sh
cd /path/to/a7s-builder
pnpm create:starter --target ../my-product --add marketing,credit-packs --plan
pnpm create:starter --target ../my-product --add marketing,credit-packs
cd ../my-product
pnpm install --frozen-lockfile
```

Available modules (10): `launch-assistant`, `image`, `video`, `tts`, `agent-api`, `media`, `sandbox`, `marketing`, `a7s`, `commerce` (alias: `credit-packs`).

> **Existing non-Builder repositories**: Run `--plan` only (e.g., `pnpm create:starter --target ../existing-site --modules image --plan`). The generator prints a diagnostic plan and refuses to overwrite non-Builder code.

### Layer 2: Enabling Features Inside `commerce`

Installing `commerce` / `credit-packs` lets you start with free login and `/account` (checkout disabled). Enable **Cloudflare Email** (default, native binding or REST API fallback), **Google OAuth**, **PBKDF2 password auth**, **Teams**, **Agent API keys**, **Redeem codes**, **Verified signup bonus**, and **Stripe / Dodo Payments / Waffo Pancake** incrementally via configuration flags — without modifying the `0001..0012` D1 migration chain (`0009..0011` add the Admin Console, Admin Agent/MCP control plane, and redeem/invoice tables; `0012` adds payment disputes, email alias normalization, signup bonus claims, View-As sessions, and hardened Last-Owner triggers; historical `0001..0011` remain immutable). See [Configuration Reference](CONFIGURATION.md).

---

## Docker-Free Path vs. Serverless Cloudflare Containers & Sandbox

- **95% of products need zero local Docker**: Pure web apps, LLM tools, image/TTS apps, marketing sites, accounts, billing, and `/mcp` servers run natively on Cloudflare Workers + D1 + R2.
- **Serverless FFmpeg Video Rendering (`MEDIA_RENDERER`)**: Runs inside **Cloudflare Containers** orchestrated by a SQLite-backed Durable Object pool (default `rendererPoolSize: 4`, configurable up to `32`). Production requires no VPS or persistent render host.
  - **First-time build vs. CI build vs. interrupted upload recovery**: By default `media/config.ts` builds from `media/Dockerfile` (`linux/amd64` Docker Buildx, locally or in CI). `--resume-image-tag <TAG>` is strictly for resuming an interrupted upload of that same pending build (requires the same `--profile`, local `.cloudflare/starter-resources.json` receipt, and omitting a new `--secrets-file` if secrets are already uploaded — it is not a first-deploy shortcut for arbitrary external tags).
- **Dynamic Code / Python / Shell Agent Workloads (`--add sandbox`)**: Install the optional `sandbox` module (`modules/sandbox/sandbox/setup.md`) to get the caller-side `SandboxExecutor` contract, UTF-8 byte-truncated `HttpSandboxExecutor` / `CloudflareContainerSandboxExecutor`, `$0` local `DryRunSandboxExecutor`, and the reference `@cloudflare/sandbox` Durable Object bridge (`sandbox/runner-do.example.ts`). Live isolated execution requires deploying a companion `@cloudflare/sandbox` Durable Object runner (or custom `POST /exec` container runner); the module exposes zero public execution routes and relies on host application auth.

---

## Starter Budget Guardrail

| Stage | Expected Cost | Notes |
| --- | --- | --- |
| Local preview (`pnpm dev` / `node commerce/local.mjs`) | **$0** | Prebuilt samples, local D1 simulation, zero cloud spend |
| Cloudflare production baseline | **From $5/mo** | Workers Paid plan; D1 & R2 include generous free tiers |
| Real AI cold-start & acceptance testing | **~$10 total** | Split across [BF16.ai](https://bf16.ai) and [EvoLink](https://evolink.ai) (each provider sets its own pricing, minimum top-up, and promotions) |

---

## Deployment Verification & Resume Troubleshooting

Run inside your generated project:

```sh
pnpm run lint
pnpm run typecheck
pnpm run build
pnpm run test:core
pnpm run deploy:check --profile default
```

When approved for cloud deployment, pick the matching database & resource path:

- **Path A (Recommended — Controlled Automatic Creation)**:
  1. Run `pnpm run deploy:check --profile default` first (offline local build & binding-name check only). Note that running `--remote-check` before cloud resources exist intentionally exits non-zero because the D1/R2 resources have not been created yet.
  2. After explicit user approval for cloud spend and remote changes, let `deploy.mjs` create, mark (`starter_environment` / `starter_owner_environment`), and migrate the dedicated Commerce or Owner D1 database automatically:
     ```sh
     pnpm run deploy --profile default --url "$ORIGIN" --secrets-file "$SECRET_FILE" --create-missing --apply-migrations
     ```
  3. Only afterward create and migrate optional auxiliary D1 databases separately (`RATE_LIMIT_DB` via `STARTER_RATE_LIMIT_DB_ID`, or `WAITLIST_DB` for `/waitlist` — `/waitlist` reads `WAITLIST_DB` or falls back to an already-initialized `COMMERCE_DB`). Never pre-seed unrelated tables into an unmarked primary D1 database or mix Owner and Commerce in one database.
- **Path B (Manually Created, Confirmed-Dedicated Empty D1 / R2)**:
  - A manually created empty D1 has no ownership marker yet (`--remote-check` or plain `--apply-migrations` fails with `D1 is unmarked`). Always bind the returned D1 UUID (`STARTER_COMMERCE_DB_ID` or `STARTER_MEDIA_OWNER_DB_ID`), obtain explicit user approval confirming the empty database is dedicated to this project, and **never** pass `--init-empty` with `--remote-check` (nor against an unknown, populated, or mismatched database):
  - **D1-only projects (without `media`)**: No R2 bucket is needed. Create the empty D1 database, bind its UUID, and initialize it:
    ```sh
    pnpm exec cf d1 create --name my-product-db --profile default
    pnpm run deploy --profile default --url "$ORIGIN" --secrets-file "$SECRET_FILE" --init-empty --apply-migrations
    ```
  - **Projects with `media` + manually created `<worker>-media` private R2 bucket & dedicated empty D1**: Match `template/media/config.ts`'s generated bucket name (`<worker-name>-media`, e.g., `my-product-media` for Worker `my-product` — `--reuse-media` reuses an exact matching name and cannot rename buckets) and bind the empty D1 UUID. When no local receipt exists and only the private bucket was pre-created (Queue still missing), confirm bucket ownership and explicitly authorize creating remaining missing media resources with `--init-empty --apply-migrations --reuse-media --create-missing` (omit `--create-missing` if all media resources already exist or a complete receipt is already present):
    ```sh
    pnpm exec cf d1 create --name my-product-db --profile default
    pnpm exec cf r2 buckets create --name my-product-media --profile default
    pnpm run deploy --profile default --url "$ORIGIN" --secrets-file "$SECRET_FILE" --init-empty --apply-migrations --reuse-media --create-missing
    ```
- **Path C (Attaching an Existing Marked D1 Database)**:
  - Bind its UUID (`STARTER_COMMERCE_DB_ID` or `STARTER_MEDIA_OWNER_DB_ID`) and verify the existing ownership marker and schema compatibility with `--remote-check` (if newer migrations are pending on that marked database, a standalone `--remote-check` intentionally reports `migrations pending` until approved), then apply pending migrations:
    ```sh
    pnpm run deploy --profile default --remote-check --url "$ORIGIN" --secrets-file "$SECRET_FILE"
    pnpm run deploy --profile default --url "$ORIGIN" --secrets-file "$SECRET_FILE" --apply-migrations
    ```

| Issue | Recovery Action |
| --- | --- |
| Deployment interrupted mid-way | Keep `.cloudflare/starter-resources.json`, run `--remote-check` first, omit `--secrets-file` if secrets are already uploaded, then re-run with the original profile/name/origin. |
| Container image uploaded before deploy finished | For an interrupted build with an existing local receipt, verify the exact tag via `pnpm exec cf containers images list --profile default --filter '^YOUR-WORKER-media$'`, then resume with `--resume-image-tag "$TAG"` using the same profile and without passing a new `--secrets-file`. |
| Existing R2/Queue resources missing from local receipt | Confirm ownership, then pass `--reuse-media`. |
| Missing Queue or Cron trigger on deployed version | Verify trigger list and pass `--repair-triggers`. |
| D1 migration preflight error | Fix reported duplicate team owners or overlapping unrefunded charges manually before re-running migrations. |

See [Cloudflare Deployment & Recovery](../template/cloudflare.md) for full details.

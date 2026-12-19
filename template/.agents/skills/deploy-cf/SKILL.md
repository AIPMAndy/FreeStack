---
name: deploy-cf
description: Interactive deployment workflow wrapping FreeStack's deterministic scripts/deploy.mjs and pinned official cf CLI (Workers, D1, R2, Email, Turnstile, Containers) with explicit cost and approval guardrails.
---

# Deploy to Cloudflare — Deterministic `cf` CLI Workflow

Use this skill whenever preparing, verifying, or deploying this project to Cloudflare.

## Hard Rules

1. **Official `cf` CLI & `scripts/deploy.mjs` Only**: Always use `pnpm run deploy:check`, `pnpm run deploy`, and `pnpm exec cf` with `cloudflare.config.ts`.
2. **Never Bypass Deterministic Tooling**: Do not manually hand-craft raw deployment commands or legacy non-`cf` config files. If unsure about a `cf` flag or binding, run `pnpm exec cf cli search "<task>"` or `pnpm exec cf schema <cmd>`, or consult `https://developers.cloudflare.com/cf/llms.txt`.
3. **Approval & Secret Hygiene**:
   - Never create billable Cloudflare resources or run a live deploy without explicit user approval.
   - Never ask for API keys, tokens, or webhook secrets in chat.
   - Pass production secrets exclusively via an untracked external `0600` JSON file (`--secrets-file /absolute/private/keys.json`).

## 4-Step Deployment Sequence

### Step 1 — Local Verification & Security Gate
```sh
pnpm run lint
pnpm run typecheck
pnpm run build
pnpm run test:core
node .agents/skills/security-scan/scripts/scan.mjs
```

### Step 2 — Deterministic Dry-Run Preflight
```sh
pnpm run deploy:check --profile default
```
Review the reported Worker name, D1/R2/Queue/Container bindings, `DEMO_MODE` state, and missing secrets. Read `cloudflare.md` (or `cloudflare.zh-CN.md`) if any preflight check flags a missing resource or binding.

### Step 3 — Confirm With the Site Owner
Present the exact deployment target (profile, Worker name, public origin, bindings to create/reuse, and whether live Commerce/Media is active) and wait for explicit approval.

### Step 4 — Execute Verified Deployment
```sh
pnpm run deploy --profile default --remote-check --url "$ORIGIN" --secrets-file "$SECRET_FILE"
```
Confirm `/api/version` (if enabled), `/robots.txt`, and primary routes respond cleanly after rollout.

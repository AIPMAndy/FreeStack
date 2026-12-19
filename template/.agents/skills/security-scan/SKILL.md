---
name: security-scan
description: Run a two-layer security gate (deterministic Node 24 scanner + semantic Cloudflare Workers / TanStack Start / D1 / LLM checklist) before committing or deploying an FreeStack project.
---

# Security Scan — Two-Layer Pre-Ship Gate

Run this skill before opening a PR, deploying to Cloudflare, or enabling live payments / AI generation.

## Layer 1 — Deterministic Scanner (Mandatory)

Run the zero-dependency Node 24 scanner from the project root:

```sh
node .agents/skills/security-scan/scripts/scan.mjs
```

Optional machine-readable output:

```sh
node .agents/skills/security-scan/scripts/scan.mjs --json
```

The scanner checks and exits with code `1` on any `HIGH` finding:
- Forbidden credential or legacy config files in the workspace (`.dev.vars`, `.env*`, `*.secrets.json`, legacy non-`cf` Worker TOML/JSONC config files).
- Toolchain drift away from the pinned official `cf` CLI in `package.json`.
- High-confidence secret tokens in tracked source files (`sk_live_*`, `whsec_*`, private keys, cloud access keys, bearer secrets).
- Server-only `a7s_sk_*` credentials misplaced into browser-shipped `src/` files or `site.config.json`.
- Accidental edits to immutable numbered Commerce SQL migrations (`commerce/migrations/0001..0008`).
- Missing `.gitignore` entries for `.dev.vars`, `.env*`, and `*.secrets.json`.
- Symbolic links inside the project tree (breaks cross-platform Windows builds).

## Layer 2 — Semantic Diff & Architecture Review

After Layer 1 passes with zero `HIGH` findings, review changed files against `.agents/skills/security-scan/references/checklist.md`, focusing on:
1. Cloudflare Workers + TanStack Start SSR secret boundary isolation.
2. Auth, session cookies, same-origin checks, CSRF/confirm tokens, and D1 sliding-window rate limits.
3. Parameterized D1 SQL queries and immutable ledger / migration boundaries.
4. SSRF endpoint-secret resupply guards (`src/kernel/runtime-config.ts`) and embed ID allowlists (`src/kernel/embed-ids.ts`).
5. Prompt injection, untrusted output rendering, and AI spend controls.

## Reporting Format

Summarize findings grouped by severity (`HIGH` → `MEDIUM` → `INFO`) with exact `file:line` references and concrete remediations. Never print raw secret values in chat or logs.

---
name: upgrade-freestack
description: Plan and apply upstream FreeStack template upgrades cleanly using starter.json version metadata, pnpm upgrade:starter --plan, structured UPGRADING.md entries, and full verification gates.
---

# Upgrade FreeStack — Structured Project Upgrade Workflow

Use this skill when bringing an existing generated project up to a newer release of **FreeStack** while protecting user customizations and D1 financial ledger invariants.

## 1. Inspect Current Baseline

1. Read `starter.json` in this project to record:
   - `version` (current template baseline, e.g., `1.1.3`)
   - `name` (Cloudflare Worker name — never change implicitly)
   - `source` (upstream commit SHA)
2. Check installed modules under `src/features/installed/` and whether `src/commerce/entry.ts` exists.
3. Ensure `git status` is clean before modifying files so every upgrade step is cleanly diffable and reversible.

## 2. Generate the Upgrade Plan

From your up-to-date local `freestack` checkout, run the non-destructive planner pointing at this project directory:

```sh
pnpm upgrade:starter --target /path/to/this-project --plan
```

Review the emitted file categories and metadata carefully:
- **`autoUpgrade`**: Unmodified stock base files and pure new files safe to write without touching user customizations.
- **`newFiles`** and **`migrationsToApply`**: Files that do not yet exist in your project (pure additions, never overwrites). `migrationsToApply` lists new SQL migrations (for example `0009..0011`) that must be applied in ascending filename order together with matching `src/commerce/*` runtime in one release window — never editing historical migrations `0001..0008`.
- **Binary assets (`.woff2` fonts, images)**: apply by direct byte-for-byte shell copy (`cp`) or Node `copyFileSync` from the upstream checkout (and copy their license files); never use text editors or text merge on binary files. List `src/assets/fonts/` and its styles together so font URLs never outrun binaries.
- **`userOwned`**: Project-owned files (`src/routes/index.tsx`, `site.config.json`, bespoke styles/routes) that must never be overwritten.
- **`needsAgentMerge`**: Shared base files you previously customized that differ from the new template — merge these deliberately rather than overwriting.

Also verify `conflicts` is empty.
Apply `starterMetaPatch` (`starter.json` and `src/starter-meta.ts` target `version`) only after all file copies, merges, and migrations complete. Pass optional `--to <version>` to plan against a specific target version. If Commerce is installed, never mix older Commerce runtime code with newer numbered migrations (`commerce/migrations/0001..0011`); upgrade the full matched Commerce release set together.

## 3. Apply `UPGRADING.md` Entries in Version Order

Read every entry in `freestack/UPGRADING.md` strictly greater than `starter.json.version` up to the target version, executing them from oldest to newest:
- Follow every **`Action required`** step and keep **`Files that move together`** synchronized.
- Update `starter.json` and `src/starter-meta.ts` only after all steps and merges for the target version are complete.

## 4. Run Full Verification Gates

```sh
pnpm install --frozen-lockfile
pnpm run lint
pnpm run typecheck
pnpm run build
pnpm run test:core
node .agents/skills/security-scan/scripts/scan.mjs
```

Run installed module suites (`test:commerce`, `test:marketing`, `test:media`, `test:sandbox`) and `pnpm run deploy:check`.

## 5. Emit the Human Handoff Checklist

Finish with a crisp handoff section listing **exact** manual actions the site owner must run or approve (never guess or fabricate IDs):
- Exact D1 migration commands (if new numbered migrations were added).
- Exact new environment variable or secret names required in `.dev.vars` or deployment `--secrets-file`.
- Any new Cloudflare binding or permission checks required before running `pnpm run deploy`.

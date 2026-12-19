---
name: growth-loop
description: Run FreeStack's evidence-driven growth and auto-CMO iteration loop connecting A7s Analytics MCP, pnpm growth commands, isolated preview branches, and pre/post-release conversion reviews.
---

# Growth Loop — A7s Analytics + Auto-CMO Iteration Workflow

Use this skill when the user wants to understand real user behavior, inspect AI crawler & referral traffic, diagnose funnel drop-offs, or run an evidence-backed product iteration.

## 1. Verify Analytics Wiring & Privacy First

1. Inspect `site.config.json` (`analytics`) and confirm whether `a7s` is installed (`src/features/installed/a7s.ts`).
2. When `commerce` is installed, verify checkout preserves automatic `a7s_visitor_id` forwarding (non-blocking `window.a7s?.('visitor')`, strict `/^[a-f0-9]{32}$/` validation, zero PII).
3. Consult `https://a7s.ai/agent.md` and `https://a7s.ai/docs/mcp.md` for official privacy script choices (`a7s-privacy.js`, `a7s-quality-privacy.js`) and server-side AI crawler tracking.

## 2. Gather Real Behavioral Evidence

- **Official A7s Remote MCP (`https://a7s.ai/mcp`)**: Query verified traffic, human vs. AI crawler separation, AI referral sources, landing/checkout conversion funnels, and custom events.
- **Local Site Setup & CMO Commands** (run from your `a7s-builder` repository checkout):
  ```sh
  # Configure or inspect A7s Analytics for an authorized domain
  pnpm growth site --target /path/to/this-project

  # Generate an evidence-backed CMO hypothesis from verified aggregates
  pnpm growth cmo --config /private/path/cmo.json
  ```

## 3. Isolated Experimentation & Draft PR

Never push unverified growth copy or layout guesses directly to `main`:
1. Create an isolated preview branch and test the proposed change:
   ```sh
   pnpm growth preview --target /path/to/this-project --config /private/path/cmo.json
   ```
2. Run project verification gates (`pnpm run lint && pnpm run typecheck && pnpm run build && pnpm run test:core`).
3. Open a Draft PR with clear hypothesis, affected metrics, and rollback plan:
   ```sh
   pnpm growth draft --target /path/to/this-project --config /private/path/cmo.json
   ```

## 4. Post-Release Measurement

After merging and deploying an approved change, compare pre- and post-release conversion rates (landing → studio action → checkout → paid order) over an equivalent time window before planning the next iteration.

---
name: launch-audit
description: Execute a five-dimension pre-launch audit (responsive -> theme -> seo -> perf -> security) wired directly to FreeStack quality gates, 8-locale SEO, and AI crawler readiness.
---

# Launch Audit — Five-Dimension Pre-Ship Loop

Run this 5-step audit before announcing or deploying a production release. Fix issues at each step before advancing.

## Step 1 — Responsive Layout & Interaction (`responsive`)
- Verify desktop (`1440×900`) and mobile (`390×844`) viewports on primary routes (`/`, `/studio`, `/landing`, `/pricing`, `/blog`, `/sign-in`, `/account`, `/admin` as installed).
- Confirm zero horizontal overflow (`document.documentElement.scrollWidth === window.innerWidth`).
- Confirm mobile tap targets `>= 44px`, mobile form inputs `>= 16px` (preventing iOS Safari auto-zoom), and clean drawer/sheet dismissal with Escape.

## Step 2 — Dual-Mode Theme & Accessibility (`theme`)
- Verify both light and dark modes (via system `prefers-color-scheme` and explicit `[data-theme]`) render with zero FOUC on initial SSR load.
- Confirm semantic status colors (`--destructive`, `--success`, `--warning`) remain distinguishable from brand `--primary`.
- Confirm visible `:focus-visible` rings, semantic landmarks (`<main>`, `<nav>`, `<header>`), and clean text wrapping across installed locales (including CJK and Korean `word-break: keep-all`).

## Step 3 — 8-Locale SEO & AI Crawler Readiness (`seo`)
- Inspect `site.config.json`: verify `officialDemo: false`, `testProtection: false`, `seo.siteUrl`, `seo.title`, `seo.description`, and `seo.ogImage`.
- Verify dynamic `/robots.txt` and `/sitemap.xml` return valid responses with accurate canonical origin and localized routes.
- Confirm non-existent `/blog/<missing>` and `/assets/<missing>` return `404` with `Cache-Control: no-store` and no `Set-Cookie`.
- When `agent-api` is enabled, verify `/agent.md` and `/mcp` documentation match live endpoints.

## Step 4 — Build, Type Safety & Performance (`perf`)
Run every applicable project gate and require 0 errors:

```sh
pnpm run lint
pnpm run typecheck
pnpm run build
pnpm run test:core
```

Run module test suites when installed (check `package.json` scripts):
- `pnpm run test:commerce`
- `pnpm run test:marketing`
- `pnpm run test:media`
- `pnpm run test:sandbox`

Confirm production client assets in `.cloudflare/output/v1/workers/default/assets/_headers` apply `public, max-age=31536000, immutable` strictly to fingerprinted JS/CSS/font files, and verify no unused heavy fonts or dead libraries bloat the initial bundle.

## Step 5 — Security & Deployment Dry-Run (`security`)
1. Run Layer 1 + Layer 2 via `.agents/skills/security-scan/SKILL.md`:
   ```sh
   node .agents/skills/security-scan/scripts/scan.mjs
   ```
2. Run deployment configuration preflight:
   ```sh
   pnpm run deploy:check
   ```
3. Output a concise 5-row launch scorecard (`PASS` / `WARN` / `BLOCK`) with exact follow-up items for the site owner.

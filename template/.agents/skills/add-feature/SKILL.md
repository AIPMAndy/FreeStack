---
name: add-feature
description: Implement a new product feature as a clean vertical slice in this FreeStack app — custom app_* D1 tables, Worker API with auth & rate limiting, UI primitives with OKLCH tokens, 8-locale i18n, SEO, and SOLID extension points.
---

# Add Feature — Vertical Slice Engineering SOP

Use this skill whenever adding a new user-facing feature or backend capability to this generated project. Follow **SOLID** boundaries so future upstream upgrades stay frictionless.

## 1. Choose the Right Extension Point First

Before editing core files, plug into the four built-in SOLID extension points:
1. **Modular Plugin Registration (`src/kernel/contracts.ts`, `src/kernel/module-server-loader.ts`, `src/kernel/client-module-registry.ts`)**: Split client UI metadata from server-only handlers: put UI navigation/root slots/user sections in `src/modules/<feature>/manifest.client.ts` (exporting `ClientModuleManifest`, client-safe imports only), and put server-only `fetch`/`queue`/`scheduled` middleware handlers, `admin.operations`, and `authHooks` in `src/modules/<feature>/module.ts` (never imported by client components). Both are auto-discovered without patching `src/server.ts` or `src/routes/__root.tsx`.
2. **AI Providers (`src/media/ai/registry.ts`)**: Register custom text/image/video/TTS adapters via `ProviderRegistry` without touching task orchestration.
3. **Payment Gateways & Lifecycle Hooks (`src/commerce/providers/`, `src/commerce/billing/hooks.ts`)**: Extend payment gateways via `registerPaymentProvider()` / `registerProviderPolicy()` and subscribe to payment/auth lifecycle hooks (`registerPaymentLifecycleHooks()`, `registerAuthLifecycleHooks()`) without altering the ledger state machine.
4. **Transactional Mail (`src/commerce/mail/`)**: Swap or extend email transport via the `MailProvider` interface.

## 2. Database & Migration Discipline

- **NEVER modify existing numbered Commerce migrations** (`commerce/migrations/0001..0013`; append new migrations cleanly and treat shipped numbers as immutable).
- Put custom application tables in a dedicated `app-migrations/` directory using an `app_` table prefix (e.g., `app_projects`, `app_bookmarks`) so schema boundaries stay unambiguous.
- Use parameterized D1 bindings (`.bind(...)`) exclusively and batch multi-statement mutations with `db.batch([...])`.

## 3. Worker API, Auth & Protection

- Validate request bodies strictly, enforce same-origin checks on state-changing routes, and apply D1 sliding-window rate limits via `src/rate-limit.ts`.
- Never trust client-supplied user IDs; resolve authenticated identity on the server.
- Keep secrets strictly server-side; validate dynamic third-party embed IDs via `src/kernel/embed-ids.ts` and dynamic settings via `src/kernel/runtime-config.ts`.

## 4. Frontend UI, Design Tokens & 8-Locale Copy

- Compose screens with `src/components/ui/*` primitives and Tailwind v4 semantic utilities (`bg-background`, `bg-card`, `text-foreground`, `text-muted-foreground`, `ring-foreground/10`, `text-destructive`).
- Never hardcode raw `#FFFFFF`/`#000000` or mix `--primary` with `--destructive`.
- Wire user-facing strings cleanly across all 8 locales (`en`, `zh`, `ja`, `ko`, `de`, `fr`, `es`, `pt`) and register any new public routes in `src/locale-paths.ts` / `sitemap.xml` when appropriate.

## 5. Verify Before Finishing

```sh
pnpm run lint && pnpm run typecheck && pnpm run build && pnpm run test:core
node .agents/skills/security-scan/scripts/scan.mjs
```

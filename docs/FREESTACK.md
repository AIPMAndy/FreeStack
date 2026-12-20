# FreeStack v1.5 — what makes this fork different

FreeStack is an independent MIT community fork of [A7s Builder](https://github.com/A7s-AI/a7s-builder) v1.3.0, maintained by **AIPMAndy**. Starting with v1.4.0 it is no longer just an upstream copy with a new name: the generated product, its tokens, storage, admin credentials, generator identity, default design, and command line all use FreeStack's own namespace. v1.5.0 adds comprehensive quality-of-life improvements including enhanced diagnostics, strengthened tests, and tighter version synchronization.

## Own namespace

| Surface | FreeStack v1.4 | Upstream compatibility |
| --- | --- | --- |
| CSS design tokens | `--fs-*` custom properties | Legacy `--a7s-*` aliases are gone; semantic tokens (`--background`, `--primary`, …) remain the primary layer |
| Browser storage / cookies | `freestack.theme.*`, `freestack_theme_*`, `freestack_admin_locale` | Old `a7s_*` keys are simply ignored on upgrade — theme preferences reset safely |
| Admin Agent keys | `fs_adm_<43 base64url chars>` | Migration `0013_freestack_admin_key_prefix.sql` relaxes the D1 CHECK to accept both `fs_adm_` and legacy `a7s_adm_` prefixes; previously issued keys stay valid |
| Generator identity | `generator: "freestack"` in `starter.json` and `starter-meta.ts` | `upgrade` and `create --add` still accept legacy `a7s-builder` / `a7s-starter` projects |
| Skills | `freestack-site-admin`, `upgrade-freestack` | Old skill folders are replaced by the upgrade plan |
| Local credential state | `~/.freestack/admin-sites.json`, `.freestack-owner/<host>/` | Legacy `~/.a7s-builder/admin-sites.json` via `A7S_ADMIN_STORE`, and `.a7s-builder-owner` / `.a7s-starter-owner` owner credentials remain readable |
| Runtime config crypto | `freestack-runtime-config-v1` HKDF labels | Decryption falls back to the legacy labels for existing ciphertext |

## Signature default theme — FreeStack Jade

New projects start from the `freestack` theme preset: a mist-white canvas (`#F5F7F4`), deep jade ink primary (`#0E5A4A`), warm amber seal accent (`#B45309`), 10px card geometry, 8px controls, and a matching dark mode. It ships in `template/src/styles/presets.css` and `template/src/theme.ts`, and `template/site.config.json` selects it by default. The ten curated DESIGN.md themes and the official paper theme remain available in the theme gallery.

## One command: `freestack`

```sh
pnpm freestack info            # version, generator id, template version, repository
pnpm freestack doctor          # Node 24+, checkout integrity, version alignment, generator & theme checks
pnpm freestack create --target ../my-product --preset launch-assistant --plan
pnpm freestack upgrade --target ../my-product --plan
```

`pnpm freestack` is `node scripts/freestack.mjs`; `freestack create` forwards to `scripts/create.mjs`, `freestack upgrade` forwards to `scripts/upgrade.mjs`. Both `--json` and human-readable output are available for `info` and `doctor`. The classic `pnpm create:starter` and `pnpm upgrade:starter` scripts remain unchanged.

## What stays the same (and why)

- **MIT license and upstream attribution** — see [`ATTRIBUTION.md`](../ATTRIBUTION.md), [`LICENSE`](../LICENSE), and [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).
- **A7s Analytics is an optional third-party integration**: when you add the `a7s` module, keep `A7S_*` environment variables, and use the `a7s_visitor_id` revenue attribution field, those names must match the external A7s Analytics service protocol. They are integration identifiers only.
- **D1 schema counts and module contracts** — all 69 application tables, 63 Commerce tables with 37 triggers, and the generator/upgrade guarantees are unchanged.
- **Legacy generated projects upgrade in place** — existing upstream `a7s-builder` / `a7s-starter` projects keep working through `pnpm freestack upgrade`, including their saved owner credentials and encrypted D1 runtime secrets.

## Release notes

Full history lives in [`CHANGELOG.md`](../CHANGELOG.md); start with the `v1.5.0` section at the top (quality-of-life improvements and test coverage), followed by `v1.4.0` (FreeStack namespace and Jade theme).

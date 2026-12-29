<div align="center">

# FreeStack

**One wish away from a production-ready AI product on Cloudflare.**

[![License: MIT](https://img.shields.io/badge/license-MIT-1D1C1A?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/badge/release-v1.5.0-0E5A4A?style=flat-square)](https://github.com/AIPMAndy/FreeStack/releases)
[![Node 24 LTS+](https://img.shields.io/badge/Node-24%20LTS%2B-339933?style=flat-square)](docs/INSTALLATION.md)
[![Cloudflare Native](https://img.shields.io/badge/Cloudflare-cf%20CLI-F38020?style=flat-square)](docs/INSTALLATION.md)

[简体中文](README.zh-CN.md) · [Agent Guide (`START.md`)](START.md) · [Installation](docs/INSTALLATION.md) · [Configuration](docs/CONFIGURATION.md) · [Attribution](ATTRIBUTION.md)

</div>

---

FreeStack is an independent community MIT fork of [A7s Builder](https://github.com/A7s-AI/a7s-builder) v1.3.0, maintained by AIPMAndy. It is an agent-native product starter: hand one product idea to **Codex · Orca · Claude Code · Antigravity** and get a production-ready Cloudflare full-stack product that previews locally first.

**v1.5.0 brings comprehensive quality-of-life improvements:** enhanced CLI diagnostics, strengthened tests, aligned documentation, refined accessibility validation, and improved developer experience across the board.

**v1.4.0 added FreeStack's own identity:** a complete FreeStack namespace (tokens, storage, admin keys, generator id, skills), the signature **FreeStack Jade** default theme, and the `freestack` CLI (`pnpm freestack doctor`, `info`, `create`, `upgrade`). See [`docs/FREESTACK.md`](docs/FREESTACK.md).

## Paste this line into your coding agent

```text
Please read https://raw.githubusercontent.com/AIPMAndy/FreeStack/main/START.md first, then turn “Create a poster and a narrated, captioned 15-second video from one product description” into a production-ready product. Show me a preview first.
```

The agent follows [`START.md`](START.md): a $0 local preview first, then accounts, payments, media, and deployment step by step.

## Quick start (Docker-free local preview)

Requires **Node.js 24 LTS+** (`>=24.0.0`) and **pnpm 10.34.5**.

```sh
git clone --depth 1 https://github.com/AIPMAndy/FreeStack.git freestack
cd freestack
pnpm create:starter --target ../my-product --preset launch-assistant --plan
pnpm create:starter --target ../my-product --preset launch-assistant
cd ../my-product
pnpm install --frozen-lockfile
pnpm dev
```

Check that `conflicts` in the `--plan` output is empty before generating. Full steps live in [`docs/INSTALLATION.md`](docs/INSTALLATION.md).

## What's inside

- **`template/`** — TanStack Start + React 19 + Cloudflare Workers base template: `cf` CLI deploys, bilingual UI, legal pages, admin console, DESIGN.md theme compiler, media studio, and a pluggable AI provider registry.
- **`modules/`** — opt-in layers:
  - `commerce` / `credit-packs`: accounts, teams, credits ledger, mail, and payments. The full Commerce ledger ships **63 tables and 37 triggers**; installing all modules yields **69 distinct D1 tables** (plus 1 runtime-created owner environment marker table).
  - `marketing`: 8-language marketing shell (`/landing`, `/pricing`, `/blog`, `/changelog`, `/waitlist`).
  - `media`: image / video / speech / music generation pipeline with a render container.
  - `sandbox`: Agent sandbox executors (local DryRun and Cloudflare Containers).
  - `a7s`: optional A7s Analytics tracking and revenue attribution.
- **`scripts/`** — generator CLI (`create:starter`), incremental upgrades (`upgrade:starter`), local growth CLI (`growth`), release tooling (`release:*`), and tests.
- **`docs/`, `guides/`** — installation, configuration, analytics, and growth guides.

## Illustrative costs

| Stage | Reference cost | Notes |
| --- | --- | --- |
| Local preview (`pnpm dev`) | **$0** | Prebuilt samples + local simulation, no cloud spend |
| Cloudflare production base | **from $5/mo** | Workers Paid plan; D1 / R2 within free tiers |
| Real AI generation & cold-start checks | **~$10 (illustrative)** | Pricing, minimum top-ups, and promos follow each provider's own terms |

## Documentation map

| Document | What it covers |
| --- | --- |
| [`START.md`](START.md) | The single canonical build & launch guide for coding agents |
| [`docs/INSTALLATION.md`](docs/INSTALLATION.md) | Install, local preview, deploy, and troubleshooting |
| [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) | Every environment variable, module, and config knob |
| [`docs/FREESTACK.md`](docs/FREESTACK.md) | FreeStack v1.4 identity, CLI, differences, and upgrade compatibility |
| [`guides/growth.md`](guides/growth.md) | Local growth CLI and automated CMO workflow |
| [`guides/analytics-admin.md`](guides/analytics-admin.md) | Read-only `/admin` analytics setup |
| [`modules/commerce/commerce/setup.md`](modules/commerce/commerce/setup.md) | Accounts, credits, and payments module setup |
| [`template/README.md`](template/README.md) | Developing, testing, and deploying a generated project |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Contributing and local quality gates |
| [`SECURITY.md`](SECURITY.md) | How to report vulnerabilities |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history (including upstream v1.3.0 notes) |

## Differences from upstream A7s Builder

- Removed the upstream marketing website, brand visuals, QR codes, founder portrait, and sponsor logos; docs and metadata are rebranded to FreeStack.
- Removed all referral / affiliate links and sponsor-benefit copy; provider notes now describe the shipped built-in defaults neutrally.
- Admin update checks point at this repository's Releases; release automation is replaced by this repo's manual release notes.
- **Own namespace (v1.4.0)**: generated projects use `--fs-*` CSS variables, `freestack.theme.*` browser storage keys, the `fs_adm_*` Admin Agent key prefix, the `freestack` generator id, `freestack-site-admin` / `upgrade-freestack` skills, and `~/.freestack` local credential state. Legacy upstream `.a7s-builder-owner` / `.a7s-starter-owner` credentials and runtime-config ciphertext stay readable during upgrades.
- **Own design & CLI (v1.4.0)**: new projects default to the signature **FreeStack Jade** theme preset; `pnpm freestack` (or `pnpm doctor`, `pnpm freestack info`, `pnpm freestack create`, `pnpm freestack upgrade`) is the single command entry.
- **Optional third-party integration**: A7s Analytics remains opt-in under the `a7s` module slug, `A7S_*` environment variables, and `a7s_visitor_id` attribution field, matching the external service protocol. Those names are compatibility identifiers only and imply no endorsement or partnership with upstream.
- Full lineage, modification scope, and license statement: [`ATTRIBUTION.md`](ATTRIBUTION.md) · detailed comparison: [`docs/FREESTACK.md`](docs/FREESTACK.md).

## License & feedback

- Code and docs are MIT licensed: upstream `Copyright (c) 2026 A7s AI`, FreeStack modifications `Copyright (c) 2026 AIPMAndy`. See [`LICENSE`](LICENSE).
- Third-party fonts, icons, dependencies, and sample assets: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- FreeStack is an unofficial community fork, not affiliated with or endorsed by A7s AI.
- Questions, ideas, and feature wishes: [GitHub Issues](https://github.com/AIPMAndy/FreeStack/issues).

---

微信：`AIPMAndy` · 公司官网：[www.a6no1.cn](https://www.a6no1.cn/) · 个人官网：[metaver.vip](https://metaver.vip/)

# Third-Party Notices & Attributions

**FreeStack** is a community fork of [A7s Builder](https://github.com/A7s-AI/a7s-builder) v1.3.0, licensed under the [MIT License](LICENSE). Upstream code and documentation are `Copyright (c) 2026 A7s AI` (see [ATTRIBUTION.md](ATTRIBUTION.md) for full lineage and modification notice); FreeStack modifications are `Copyright (c) 2026 AIPMAndy`.

Upstream brand visuals, founder imagery, QR codes, sponsor logos and the marketing website are **not** distributed in this repository. This repository and its generated projects include or reference the following third-party open-source assets, fonts, voices, container system packages, and upstream software packages.

## Optional sign-in service

- **Google Identity Services** — Sites opting into Google One Tap load the [Google-hosted JavaScript client](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) on the sign-in form. The client and Google branding are served by Google and are not redistributed in this repository.

## Fonts (SIL OFL-1.1)

- **Inter** — Designed by Rasmus Andersson. Licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- **Newsreader** — Designed by Production Type. Licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- **Geist & Geist Mono** — Copyright 2024 The Geist Project Authors (`https://github.com/vercel/geist-font`). Licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- **Plus Jakarta Sans** — Copyright 2020 The Plus Jakarta Sans Project Authors (`https://github.com/tokotype/PlusJakartaSans`). Licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- **IBM Plex Sans** — Copyright 2019 IBM Corp. All rights reserved. Licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- **IBM Plex Mono** — Copyright 2017 IBM Corp. All rights reserved. Licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- **JetBrains Mono** — Copyright 2020 The JetBrains Mono Project Authors (`https://github.com/JetBrains/JetBrainsMono`). Licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- **Bundled WOFF2 Redistribution Notice**: Latin-subset WOFF2 binaries (obtained from pinned Fontsource OFL-1.1 distributions) and their complete license texts are redistributed under `template/src/assets/fonts/` and `template/src/assets/fonts/LICENSES/` and are copied into generated applications under the same SIL Open Font License 1.1 terms. Every WOFF2 file is redistributed verbatim from the official Fontsource distribution alongside its corresponding original Fontsource OFL license text, with no font binary modifications made by this project.
- **Liberation Fonts (`fonts-liberation`)** & **Noto CJK Fonts (`fonts-noto-cjk`)** — Licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL). Installed inside the optional Cloudflare Containers video renderer image (`template/media/Dockerfile`) at container build time from Debian repositories; no font binaries are redistributed in this source repository.
- Note: Offline sample rendering (`scripts/render-sample.py`) is a maintainer-only script that rasterizes sample frames locally using Python **Pillow** (MIT-CMU License) and open-source system fonts (Inter / Liberation / DejaVu / Newsreader / **Noto Sans** under SIL OFL-1.1) without bundling or redistributing font binaries inside generated projects.

## Icons (ISC License)

- **Lucide** — Open-source icon set licensed under the [ISC License](https://github.com/lucide-icons/lucide/blob/main/LICENSE).

## Design System Catalog & Reference Specifications (MIT License)

- **VoltAgent `awesome-design-md`** (`https://github.com/VoltAgent/awesome-design-md`, MIT License, `Copyright (c) 2026 VoltAgent`) — FreeStack (from A7s Builder) includes a cleaned 82-entry pure-MIT metadata index (`template/scripts/design-catalog.json`) and 10 offline-bundled, MIT-licensed `DESIGN.md` design system analysis documents under `template/scripts/design-curated/` (`airbnb`, `apple`, `claude`, `clickhouse`, `ibm`, `posthog`, `resend`, `supabase`, `vercel`, `wise`).
- **On-Demand Remote Entries**: Additional MIT-licensed catalog entries fetched directly by end users via `pnpm design:use <slug>` are not redistributed inside this repository; non-MIT entries with redistribution restrictions are excluded from `design-catalog.json`.
- **Trademark & Original Branding Notice**: All third-party brand names, trademarks, logos, and proprietary font names referenced in `DESIGN.md` analyses belong exclusively to their respective owners; FreeStack is not affiliated with, endorsed by, or sponsored by any analyzed brand. These documents provide visual design tokens and layout guidelines only — developers must replace **100%** of brand names, logos, domains, and copy with their own original brand identity.

## Sample Media

- **Focal Arc Sample Campaign** (`template/public/sample/`) — Original visuals, copy, subtitle text, and edits created for A7s Builder (`Copyright (c) 2026 A7s AI`), dedicated under **CC0 1.0 Universal** as detailed in [template/public/sample/MEDIA-LICENSE.txt](template/public/sample/MEDIA-LICENSE.txt).

## Synthetic Voice Attribution

- **Piper `en_US-ljspeech-medium`** — Offline narration in the prebuilt Focal Arc sample was rendered using Piper's `en_US-ljspeech-medium` voice model. Per its [model card](https://huggingface.co/rhasspy/piper-voices/blob/v1.0.0/en/en_US/ljspeech/medium/MODEL_CARD), the underlying [LJ Speech Dataset](https://keithito.com/LJ-Speech-Dataset/) is in the public domain. No voice model weights are bundled in this repository.

## Container Runtime System Packages (Optional `media` Module)

When building the optional Cloudflare Containers video rendering image (`template/media/Dockerfile`), the user's container build installs system packages directly from official Debian package repositories (not redistributed in this repository):

- **FFmpeg / ffprobe** — Licensed under LGPL-2.1+ / GPL-2+ (per Debian package build configuration).
- **`fonts-liberation`** & **`fonts-noto-cjk`** — Licensed under SIL Open Font License 1.1.

## Major Direct Open-Source Dependencies (Summary)

The table below summarizes the direct open-source packages declared in `template/package.json` and optional modules (permissive licenses for runtime/build tooling). For the exhaustive resolved dependency tree including every transitive package, inspect `template/pnpm-lock.yaml` and each package's `LICENSE` file in `node_modules/`.

| Package / Ecosystem | License | Upstream |
| --- | --- | --- |
| React & React DOM | MIT | https://react.dev |
| TanStack Router, TanStack Start & `@tanstack/router-generator` | MIT | https://tanstack.com/router |
| Vite & `@vitejs/plugin-react` | MIT | https://vite.dev |
| Cloudflare `cf` CLI (`cf@1.0.0`) | MIT OR Apache-2.0 | https://developers.cloudflare.com/cf/ |
| `@cloudflare/vite-plugin` | MIT | https://developers.cloudflare.com/workers/vite-plugin/ |
| `@waffo/pancake-ts` (optional Commerce module) | MIT | https://github.com/waffo-com/waffo-pancake-sdk-ts |
| `@biomejs/biome` | MIT OR Apache-2.0 | https://biomejs.dev |
| TypeScript | Apache-2.0 | https://www.typescriptlang.org |
| `@types/node`, `@types/react`, `@types/react-dom` | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| Playwright (`@playwright/test`) | Apache-2.0 | https://playwright.dev |
| `@fontsource-variable/inter` & `@fontsource-variable/newsreader` | OFL-1.1 | https://fontsource.org |
| `lucide-static` | ISC | https://github.com/lucide-icons/lucide |
| `caniuse-lite` (browser support metadata) | CC-BY-4.0 | https://github.com/browserslist/caniuse-lite |
| Pillow (maintainer offline sample script `scripts/render-sample.py` only) | MIT-CMU | https://python-pillow.org |

### Development & Test-Only Weak-Copyleft Tooling

The following weak-copyleft components appear strictly as **development, local-simulation, build, or accessibility-testing dependencies** and are **never bundled into or distributed with generated application source code or production Workers**:

- **`lightningcss`** (MPL-2.0) — Transitive CSS bundler dependency used by Vite during build time.
- **`libvips` via `@img/sharp-*`** (LGPL-3.0-or-later) — Transitive native dependency of `miniflare` (used by `cf dev` local simulation only).

For complete dependency license details, inspect the resolved packages in `template/pnpm-lock.yaml` and each package's `LICENSE` file in `node_modules/`.

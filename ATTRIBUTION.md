# Attribution & Upstream Lineage · 来源与修改声明

## Upstream project

FreeStack is a community fork and derivative work of **A7s Builder**:

- Repository: <https://github.com/A7s-AI/a7s-builder>
- Version used as the base: **v1.3.0** (tag `v1.3.0`, commit `d3cffb1f5156a3ddc5dc98b50134fbce328d7dad`)
- License: MIT — `Copyright (c) 2026 A7s AI`
- Original MIT license text is preserved verbatim in [`LICENSE`](LICENSE) (with an added line for FreeStack modifications).

## FreeStack modifications

- Maintainer: **AIPMAndy** (<https://github.com/AIPMAndy>)
- License of modifications: MIT — `Copyright (c) 2026 AIPMAndy (FreeStack modifications)`
- Nature of this repository: unofficial community fork. It is **not** affiliated with, authorized by, or endorsed by A7s AI.

### What was changed relative to v1.3.0

1. **Rebranding**: repository/package metadata, documentation, template copy, admin console strings, and release tooling were renamed from "A7s Builder" to "FreeStack"; upstream project URLs, issue links, agent entrypoints, and the admin release feed now point to `AIPMAndy/FreeStack`.
2. **Removed assets and website**: the upstream `website/` marketing site, `docs/assets/` (README hero screenshots and the "AI Liu Xiaopai" QR code), the founder portrait, sponsor logos/marks, and the upstream `.github/workflows/release.yml` deployment workflow were removed. They are not distributed in this repository.
3. **Removed promotion**: all affiliate / referral URLs, UTM campaign links, sponsor-benefit claims ("first top-up bonus", "fee-free volume", partner rate locks), and sponsor-status disclosures were removed or rewritten as neutral provider descriptions.
4. **Documentation rewrite**: `README.md`, `README.zh-CN.md`, this file, `CONTRIBUTING.md`, and `SECURITY.md` were rewritten for FreeStack; upstream provider/payment sections in `START.md` and `docs/` were neutralized.
5. **Own FreeStack namespace (v1.4.0)**: CSS custom properties use `--fs-*`, browser keys use `freestack.theme.*` / `freestack_*`, Admin Agent keys use the `fs_adm_*` prefix (additive migration `0013_freestack_admin_key_prefix.sql` also accepts legacy `a7s_adm_*` keys), new projects record `generator: "freestack"`, skills are named `freestack-site-admin` and `upgrade-freestack`, and local credential state lives under `~/.freestack`. Upgrade code keeps reading upstream `.a7s-builder-owner` / `.a7s-starter-owner` owner credentials and legacy runtime-config ciphertext so existing deployments migrate cleanly.
6. **Third-party integration names kept**: the optional A7s Analytics integration keeps its `a7s` module slug, `A7S_*` environment variables, `a7s_visitor_id` attribution field, and vendor script names because they are part of the external A7s Analytics service protocol. These identifiers do not indicate sponsorship or endorsement.

### What was kept with attribution

- Upstream source code, migrations, tests, and documentation under the MIT License.
- `CHANGELOG.md`, `UPGRADING.md`, and `.changesets/` release history/tooling derived from upstream (upstream entries retain their "A7s Builder" naming as historical record).
- `template/public/sample/` — the Focal Arc sample campaign by A7s AI, dedicated to the public domain under CC0 1.0 (see `template/public/sample/MEDIA-LICENSE.txt`).
- Third-party notices are preserved in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Note on trademarks

"A7s Builder", "A7s Analytics", "A7s AI", and third-party names referenced in this repository belong to their respective owners. References to them in this fork are for attribution, compatibility, or describing integrations written against those services.
# Contributing to FreeStack · 参与贡献指南

Thank you for helping make **FreeStack** better! · 感谢你为 **FreeStack** 贡献代码、文档与反馈！

---

## English

### What We Welcome

- Bug fixes, regression tests, and edge-case hardening across `scripts/`, `template/`, and `modules/`.
- New AI model providers (`ProviderRegistry`), payment providers (`registerPaymentProvider` / `registerProviderPolicy`), and transactional mail providers (`MailProvider`).
- Documentation improvements, translations (8 built-in locales), and developer experience enhancements.

### Architectural & Engineering Rules

1. **SOLID Strategy Extensions**: Add new AI, payment, or mail providers via the built-in registries (`template/src/media/ai/registry.ts`, `modules/commerce/src/commerce/providers/`, `modules/commerce/src/commerce/mail/`) rather than hardcoding vendor conditionals into core orchestration.
2. **Official Cloudflare `cf` CLI Only — Zero `wrangler`**:
   - All tooling, templates, tests, and scripts must use the pinned official **`cf` CLI** (`cf@1.0.0`) and `cloudflare.config.ts`.
   - **Never** add `wrangler` to dependencies, lockfiles, scripts, or generated output, and **never** commit `wrangler.toml` or `wrangler.jsonc`.
3. **Runtime Version**: Target **Node.js 24 LTS+** (`>=24.0.0`, compatible with Node 26 LTS) and `pnpm 10.34.5`.
4. **Design Tokens (`--a7s-*`)**: Keep all CSS custom properties strictly under the `--a7s-*` namespace and preserve both Light (warm rice paper `#FAF8F3` + vermilion seal `#8F2429`) and Dark (obsidian inkstone `#141311` + `#C94A4E`) themes.
5. **Protect Existing Commerce Migrations**: Never rewrite existing numbered SQL files in `modules/commerce/commerce/migrations/0001..0008`.
6. **Secret & Privacy Hygiene**: Never commit API keys, webhook secrets, personal local paths, real cloud resource IDs, or unstripped image EXIF/XMP metadata.

### Changesets & Releases

- For any user-visible change, add a card in [`.changesets/`](.changesets/README.md) with `type` (`breaking | feat | fix | docs`) and `bump` (`major | minor | patch`). Skip changesets for internal refactors, tests, or CI-only tweaks.
- Start the body with **one plain-spoken, complete English sentence** ending in `.`, `!`, or `?`, followed by a blank line and optional context or external credit (`Thanks @handle (#12).`).
- Maintainers prepare releases with `pnpm release:prepare` (preview via `--dry-run`), which updates [CHANGELOG.md](CHANGELOG.md) and synchronized version manifests. Pushing a `vX.Y.Z` tag is followed by publishing the GitHub Release notes (`pnpm release:notes`).

### Local Quality Gates (Run Before Opening a PR)

```sh
set -e

# 1. Release consistency & root tests (generator, docs & anchor checks, runtime hardening)
pnpm release:check && pnpm test

# 2. Generated full-module smoke test (outside the repo; set -e / && stops immediately on any failure)
# Both Launch renders require Python 3, ffprobe and FFmpeg with libass, libx264, libmp3lame and AAC.
node --test scripts/media-launch.integration.mjs
pnpm create:starter --target /tmp/fs-pr-check --preset launch-assistant --add marketing,media,credit-packs,sandbox
(
  set -e
  cd /tmp/fs-pr-check
  pnpm install --frozen-lockfile &&
  pnpm run lint && pnpm typecheck && pnpm build &&
  pnpm run test:core && pnpm run test:commerce && pnpm run test:marketing && pnpm run test:sandbox &&
  STARTER_COMMERCE_FIXTURE="$PWD" pnpm run test:media &&
  pnpm run deploy:check
)
```

---

## 简体中文

### 欢迎贡献的方向

- `scripts/`、`template/` 与 `modules/` 的缺陷修复、回归单测与健壮性加固。
- 基于内置策略注册表的新 AI 模型网关（`ProviderRegistry`）、新支付渠道（`registerPaymentProvider` / `registerProviderPolicy`）与新邮件通道（`MailProvider`）。
- 文档完善、8 语种翻译优化与开发者体验改进。

### 工程与架构红线

1. **遵循 SOLID 策略扩展**：新增模型、支付或邮件服务商时，请通过内置注册表扩展，不要把供应商分支硬编码到核心账本或任务编排逻辑中。
2. **仅使用官方 Cloudflare `cf` CLI，严禁引入 `wrangler`**：
   - 全仓统一使用锁定版本官方 `cf` CLI（`cf@1.0.0`）与 `cloudflare.config.ts`。
   - **严禁**在依赖、lockfile、脚本或生成产物中引入 `wrangler`，也不要提交 `wrangler.toml` / `wrangler.jsonc`。
3. **运行时要求**：**Node.js 24 LTS+**（兼容 Node 26 LTS，`>=24.0.0`）与 `pnpm 10.34.5`。
4. **设计令牌规范（`--a7s-*`）**：所有 CSS 变量统一使用 `--a7s-*` 命名空间，保持浅色暖白宣纸（`#FAF8F3` + `#8F2429`）与深色黑曜研墨（`#141311` + `#C94A4E`）双主题一致。
5. **保护账本迁移链**：切勿改写既有编号迁移 `modules/commerce/commerce/migrations/0001..0008`。
6. **密钥与隐私红线**：切勿在代码、Issue 或 PR 中粘贴真实 API Key、Webhook 密钥、本机个人路径、真实云端资源 ID 或带 EXIF/XMP 元数据的图片。

### 变更卡片（Changesets）与发版

- 任何对用户可见的改动，请在 [`.changesets/`](.changesets/README.md) 新增卡片（纯内部重构、测试补充或 CI 调整无需填写）。正文首行须为**单句完整、说人话的英文**（以 `.`、`!` 或 `?` 结尾），空一行后可附补充说明或外部致谢 `Thanks @handle (#12).`。
- 维护者发版时运行 `pnpm release:prepare` 更新 [CHANGELOG.md](CHANGELOG.md) 与全仓版本号，推送 `vX.Y.Z` tag 后发布 GitHub Release notes（`pnpm release:notes`）。

### 提交 PR 前必跑质检

请在提交前完整运行上方英文段列出的 `pnpm release:check`、`pnpm test` 与生成项目全量 `lint` / `typecheck` / `build` / `test:*` / `deploy:check`。
完整媒体验收还须在仓库根目录运行 `node --test scripts/media-launch.integration.mjs`，两项渲染测试需要 Python 3、ffprobe 和支持 libass、libx264、libmp3lame 及 AAC 的 FFmpeg。

Need help or reporting a security issue? See [SECURITY.md](SECURITY.md) or open a GitHub Issue / private security advisory.

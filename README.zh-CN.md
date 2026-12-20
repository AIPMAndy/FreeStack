<div align="center">

# FreeStack

**一句话许愿，把想法做成跑在 Cloudflare 上的生产级 AI 产品。**

[![License: MIT](https://img.shields.io/badge/license-MIT-1D1C1A?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/badge/release-v1.5.0-0E5A4A?style=flat-square)](https://github.com/AIPMAndy/FreeStack/releases)
[![Node 24 LTS+](https://img.shields.io/badge/Node-24%20LTS%2B-339933?style=flat-square)](docs/INSTALLATION.zh-CN.md)
[![Cloudflare Native](https://img.shields.io/badge/Cloudflare-cf%20CLI-F38020?style=flat-square)](docs/INSTALLATION.zh-CN.md)

[English](README.md) · [Agent 总指南 (`START.md`)](START.md) · [安装](docs/INSTALLATION.zh-CN.md) · [配置参考](docs/CONFIGURATION.zh-CN.md) · [上游署名](ATTRIBUTION.md)

</div>

---

FreeStack 是 [A7s Builder](https://github.com/A7s-AI/a7s-builder) v1.3.0 的 MIT 社区衍生版，由 AIPMAndy 维护。它是一套面向编程 Agent 的「许愿式」AI 产品脚手架：把一句产品想法交给 **Codex · Orca · Claude Code · Antigravity**，就能在 Cloudflare 上生成本机可预览、可部署的全栈产品。

**v1.5.0 带来全面的体验优化：** 增强的 CLI 诊断、更强的测试覆盖、对齐的中英文文档、改进的可访问性验证与开发体验。

**v1.4.0 起换上 FreeStack 自己的完整身份：** 全链路 FreeStack 命名空间（设计变量、存储键、管理密钥、生成器 ID、技能目录）＋签名默认主题 **FreeStack 墨青**＋自有 `freestack` 命令行（`pnpm freestack doctor`、`info`、`create`、`upgrade`）。详见 [`docs/FREESTACK.zh-CN.md`](docs/FREESTACK.zh-CN.md)。

## 把这一行交给编程 Agent

```text
请先读 https://raw.githubusercontent.com/AIPMAndy/FreeStack/main/START.md ，帮我把「输入一句产品介绍，生成一张海报和一条带配音字幕的 15 秒短片」做成生产级产品，先给我看预览。
```

Agent 会按 [`START.md`](START.md) 的流程：先在本机 $0 预览，确认后再逐步接入账户、支付、媒体与部署。

## 本机快速上手（无需 Docker）

前置：**Node.js 24 LTS+**（`>=24.0.0`）与 **pnpm 10.34.5**。

```sh
git clone --depth 1 https://github.com/AIPMAndy/FreeStack.git freestack
cd freestack
pnpm create:starter --target ../my-product --preset launch-assistant --plan
pnpm create:starter --target ../my-product --preset launch-assistant
cd ../my-product
pnpm install --frozen-lockfile
pnpm dev
```

先检查 `--plan` 输出里 `conflicts` 为空，再执行正式生成。详细步骤见 [`docs/INSTALLATION.zh-CN.md`](docs/INSTALLATION.zh-CN.md)。

## 里面有什么

- **`template/`** — TanStack Start + React 19 + Cloudflare Workers 基础模板：`cf` CLI 部署、双语 UI、法律页、后台管理、Design.md 主题编译、媒体工作台与可插拔 AI 供应商注册表。
- **`modules/`** — 按需叠加的模块：
  - `commerce` / `credit-packs`：账户、团队、积分账本、邮件与支付。完整 Commerce 账本包含 **63 张表、37 个触发器**；安装全部模块时共 **69 种 D1 应用表**（外加 1 张运行期站主环境标记表）。
  - `marketing`：8 语种官网外壳（`/landing`、`/pricing`、`/blog`、`/changelog`、`/waitlist`）。
  - `media`：图像 / 视频 / 语音 / 音乐生成管线与渲染容器。
  - `sandbox`：Agent 沙箱执行器（本地 DryRun 与 Cloudflare Containers）。
  - `a7s`：A7s Analytics 统计与转化归因接入。
- **`scripts/`** — 生成器 CLI（`create:starter`）、增量升级（`upgrade:starter`）、本地增长 CLI（`growth`）、发布工具（`release:*`）与测试。
- **`docs/`、`guides/`** — 安装、配置、分析与增长指南。

## 成本预期

| 阶段 | 参考成本 | 说明 |
| --- | --- | --- |
| 本机预览（`pnpm dev`） | **$0** | 预制样例 + 本机模拟，无云端开销 |
| Cloudflare 生产底座 | **$5/月 起** | Workers Paid 套餐；D1 / R2 在免费额度内 |
| 真实 AI 生成与冷启动验收 | **约 $10 起（示意）** | 具体价格、最低充值与活动以所选 AI 供应商官网为准 |

## 文档

| 文档 | 内容 |
| --- | --- |
| [`START.md`](START.md) | 给编程 Agent 的完整建站总指南（单一权威入口） |
| [`docs/INSTALLATION.zh-CN.md`](docs/INSTALLATION.zh-CN.md) | 安装、本机预览、部署与排错 |
| [`docs/CONFIGURATION.zh-CN.md`](docs/CONFIGURATION.zh-CN.md) | 全部环境变量、模块与配置项 |
| [`docs/FREESTACK.zh-CN.md`](docs/FREESTACK.zh-CN.md) | FreeStack v1.4 自有标识、CLI、差异与升级兼容说明 |
| [`guides/growth.zh-CN.md`](guides/growth.zh-CN.md) | 本地增长 CLI 与自动化 CMO 流程 |
| [`guides/analytics-admin.zh-CN.md`](guides/analytics-admin.zh-CN.md) | 只读 `/admin` 统计面板接入 |
| [`modules/commerce/commerce/setup.zh-CN.md`](modules/commerce/commerce/setup.zh-CN.md) | 账户、积分与支付模块接入 |
| [`template/README.zh-CN.md`](template/README.zh-CN.md) | 生成后的项目怎么开发、测试与部署 |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | 参与贡献与本地质量门 |
| [`SECURITY.md`](SECURITY.md) | 安全漏洞报告方式 |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本变更记录（含上游 v1.3.0 历史） |

## 与上游 A7s Builder 的差异

- 删除上游官方营销站、品牌视觉、二维码、创始人头像与赞助商 logo；文档与元数据统一为 FreeStack 品牌。
- 移除全部推广 / 返利链接与赞助商权益文案；AI 与支付供应商说明改为中立的内置默认介绍。
- 管理后台的更新检查指向本仓库 Releases；发布流程改为本仓库的手动发布说明。
- **自有命名空间（v1.4.0）**：生成的项目全面使用 `--fs-*` CSS 变量、`freestack.theme.*` 浏览器存储键、`fs_adm_*` 管理员密钥前缀、`freestack` 生成器标识、`freestack-site-admin` / `upgrade-freestack` 技能目录与 `~/.freestack` 本地凭据目录；升级时仍兼容读取上游的 `.a7s-builder-owner` / `.a7s-starter-owner` 凭据与旧版运行时配置密文。
- **自有设计与 CLI（v1.4.0）**：新项目默认使用签名主题 **FreeStack 墨青**；`pnpm freestack`（含 `pnpm doctor`、`pnpm freestack info`、`pnpm freestack create`、`pnpm freestack upgrade`）成为统一命令入口。
- **可选第三方接入**：A7s Analytics 仍以 `a7s` 模块名、`A7S_*` 环境变量与 `a7s_visitor_id` 归因字段提供，保持与其外部服务协议兼容；这些名称仅为技术集成标识，不代表与上游存在背书或合作关系。
- 完整血缘、修改范围与许可声明见 [`ATTRIBUTION.md`](ATTRIBUTION.md)；详细差异见 [`docs/FREESTACK.zh-CN.md`](docs/FREESTACK.zh-CN.md)。

## 开源许可与反馈

- 代码与文档基于 MIT 许可：上游 `Copyright (c) 2026 A7s AI`，FreeStack 修改 `Copyright (c) 2026 AIPMAndy`。详见 [`LICENSE`](LICENSE)。
- 第三方字体、图标、依赖与样例素材声明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- FreeStack 是社区衍生项目，与 A7s AI 无隶属关系，也未获其官方认可或背书。
- 问题、建议与功能许愿：欢迎到 [GitHub Issues](https://github.com/AIPMAndy/FreeStack/issues) 反馈。
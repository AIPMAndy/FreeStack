# 环境变量与全量配置手册

[English](CONFIGURATION.md) · [安装与增量指南](INSTALLATION.zh-CN.md) · [Agent 总指南 (`START.md`)](../START.md)

FreeStack 严格区分 **构建期配置**（由 `site.config.json` 与 Shell `STARTER_*` 环境变量在 `cf build` / `cf deploy` 阶段编译进绑定）与 **运行期 Worker 环境变量及 Secrets**（本地放进未追踪的 `.dev.vars`，生产通过 `cf` Secrets 注入）。

> 可直接复制 [`template/.dev.vars.example`](../template/.dev.vars.example) 为 `.dev.vars` 进行本地开发。**严禁提交 `.dev.vars`、`.env*` 或 `*.secrets.json`。**

---

## 1. `DEMO_MODE` 的自动推导机制（如何切开真实 AI 与 Commerce）

`site.config.json` **没有** `demoMode` 字段——在 `site.config.json` 里写 `demoMode` 键不会生效。Worker 的 `DEMO_MODE` 文本绑定由 `cloudflare.config.ts` 与 `commerce/bindings.ts` 在**构建期自动推导**（并且 `scripts/deployment.mjs` 强制断言 `DEMO_MODE === String(!commerce && !media)`）：

- **默认状态（`DEMO_MODE='true'`）**：即使你在本地 `.dev.vars` 里填入了 `BF16_API_KEY`、`OPENROUTER_API_KEY` 或 `EVOLINK_API_KEY`，接口依然会返回 **$0 预制样例**。
- **自动切换为 `DEMO_MODE='false'`**：只要满足以下**任意一项**（且 `officialDemo` 与 `testProtection` 均为 `false`），构建期即自动关闭 Demo Mode：
  1. **开启真实媒体（Live Media，`template/scripts/runtime.ts` 的 `checkRuntime()` 强校验）**：须先安装 `media` 模块，**并且**处于激活 Commerce（`STARTER_COMMERCE_ACTIVE=true`）或独立 `owner` 模式（`pnpm media:owner`），再将 `media.enabled: true`、已安装能力对应的 `media.units`、`media.callbackOrigin` 与 `media.outputHosts` **合并**进 `site.config.json`（配齐对应 D1/R2/Queue/Container 资源）。仅激活 Commerce 而不设 `media.enabled: true` 会将 Commerce 路由切为 `DEMO_MODE='false'`，但**不会**生成 `MEDIA_LIVE`。
  2. **激活账户与计费（Live Commerce）**：构建期 Shell 环境变量设置 `STARTER_COMMERCE_ACTIVE=true`（同时配齐 `STARTER_COMMERCE_DB_ID`、`STARTER_COMMERCE_ORIGIN`、`STARTER_COMMERCE_MODE`）。
- **官方演示模式 vs. 自托管项目**：`officialDemo: true` 的演示构建永久锁定 Demo Mode。在**自托管项目**中调试真实 AI 文案 / 生图 / 配音 / 视频时：
  1. 确认 `site.config.json` 中 `officialDemo: false` 且 `testProtection: false`。
  2. 安装 `media` 并选择激活 Commerce（`STARTER_COMMERCE_ACTIVE=true`）或独立 `owner` 模式（`pnpm media:owner`），随后将 `media.enabled: true`、与已安装能力匹配的 `media.units`、`media.callbackOrigin` 与 `media.outputHosts` 合并写入 `site.config.json`。
  3. 在未追踪的 `.dev.vars`（本地 `cf dev`）或仓库外 `0600` JSON 密钥文件（云端部署）中填入所选供应商密钥：内置默认 `BF16_API_KEY` / `EVOLINK_API_KEY`，或在普通 Commerce 在线生成配置 `media.textProvider: "openrouter"` + `media.openrouterModel` 时填入 `OPENROUTER_API_KEY`。

---

## 2. 构建期 Shell 环境变量（`process.env.STARTER_*`）

在执行 `cf build` / `cf deploy` 之前于 Shell 环境中设置（由 `cloudflare.config.ts`、`commerce/bindings.ts`、`media/config.ts` 读取；仅写入 `.dev.vars` 不会触发绑定变化）：

| 变量名 | 所属模块 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `STARTER_RATE_LIMIT_DB_ID` | Core 限流 | 未设 | 绑定共享 D1 `RATE_LIMIT_DB`（应用 `migrations/0001_rate_limits.sql`）；未设时退回进程内存 |
| `STARTER_TURNSTILE_SITE_KEY` / `STARTER_TURNSTILE_HOSTNAMES` | Core 防刷 | 未设 | 开启可选 **Cloudflare Turnstile** 保护模板的注册与登录环节（邮箱登录/注册 `login`、密码注册 `signup`、密码登录 `login`），自动注入 `TURNSTILE_SECRET_KEY` |
| `STARTER_MEDIA_OWNER_DB_ID` | Media 站主 | 未设 | 站主工作室专用 D1 UUID（由 `pnpm media:owner` 自动管理） |
| `STARTER_MEDIA_OWNER_ORIGIN` | Media 站主 | 未设 | 站主工作室精确 HTTPS Origin |
| `STARTER_VERSION_READ_TOKEN` | 部署 CLI | 未设 | 受保护 Worker 部署前后用于校验 `/api/version` 的本地只读令牌 |
| `STARTER_COMMERCE_ACTIVE` | Commerce | 未设 | 设为 `'true'` 开启账户、积分、邮件与支付绑定 |
| `STARTER_COMMERCE_DB_ID` | Commerce | 未设 | Commerce 激活时必填的 D1 UUID |
| `STARTER_COMMERCE_ORIGIN` | Commerce | 未设 | 精确站点 Origin（生产必须 `https://...`，本地 `test` 支持 `http://127.0.0.1:<port>`） |
| `STARTER_COMMERCE_MODE` | Commerce | 未设 | Commerce 激活时必填 `'test'` 或 `'live'` |
| `STARTER_COMMERCE_TEAMS` | Commerce | `'false'` | 开启可选团队空间与成员邀请 |
| `STARTER_COMMERCE_AGENT` | Commerce | `'false'` | 开启 `/account/apikeys` 用户级 Agent API 密钥（`/account#keys` 等旧版哈希路径会自动重定向） |
| `STARTER_COMMERCE_REDEEM` | Commerce | 未设 | 设为 `'true'` 在构建期编译 `COMMERCE_REDEEM_ENABLED=true`，开启前台兑换码核销 |
| `STARTER_COMMERCE_PASSWORD` | Commerce | 未设 | 设为 `'true'` 开启 PBKDF2-SHA256 邮箱密码登录/找回/改密 |
| `STARTER_COMMERCE_GOOGLE_ONE_TAP` | Commerce | 未设 | 设为 `'true'` 在 HTTPS 登录页启用 Google One Tap，独立于跳转登录。[Google Cloud 配置与登录验收](../modules/commerce/commerce/google-one-tap.zh-CN.md) |
| `STARTER_COMMERCE_GOOGLE` | Commerce | 未设 | 设为 `'true'`（仅 HTTPS）开启 Google OpenID Connect |
| `STARTER_COMMERCE_EMAIL` | 邮件 · 默认 | 未设 | 设为 `'true'` 自动绑定 **Cloudflare Email Service（`COMMERCE_EMAIL`，默认首选）** |
| `STARTER_COMMERCE_MAIL_PROVIDER` | 邮件路由 | 自动 | 可选显式指定：`cloudflare` \| `resend` \| `smtp_relay`。显式设为 `cloudflare` 同样自动对称绑定 `COMMERCE_EMAIL` |
| `STARTER_COMMERCE_RESEND` | 邮件 · Resend | 未设 | 设为 `'true'` 启用 Resend HTTP API（`COMMERCE_RESEND_API_KEY`） |
| `STARTER_COMMERCE_SMTP_RELAY` | 邮件 · SMTP | 未设 | 设为 `'true'` 启用 HTTPS SMTP Relay（`COMMERCE_SMTP_RELAY_URL`；带鉴权加 `STARTER_COMMERCE_SMTP_RELAY_AUTH=true`） |
| `STARTER_COMMERCE_REVIEW` | Commerce | 未设 | 设为 `'true'` 绑定 `COMMERCE_REVIEW_OWNER`，开启 `/owner/directory` 人工复核 |
| `STARTER_COMMERCE_CATALOG` | Commerce | 自动 | 启用任意支付渠道时自动绑定；亦可显式设 `'true'` |
| `STARTER_WAFFO_ENABLED` / `..._KEEP_EXISTING` / `STARTER_WAFFO_CUSTOM_WEBHOOK_KEY` | 支付 · Waffo | 未设 | 启用 Waffo Pancake 新下单 / 保留老订单 / 绑定自定义 `WAFFO_WEBHOOK_PUBLIC_KEY` |
| `STARTER_DODO_ENABLED` / `..._KEEP_EXISTING` | 支付 · Dodo | 未设 | 启用 Dodo Payments 新下单 / 保留老订单通道 |
| `STARTER_STRIPE_ENABLED` / `..._KEEP_EXISTING` | 支付 · Stripe | 未设 | 启用 Stripe 新下单 / 仅保留老订单 Webhook 与账单入口 |

---

## 3. 运行期 Secrets（`--secrets-file`）、文本绑定、资源绑定与扩展变量分表

> **`validateSecrets()` 严格校验规则（`template/scripts/deployment.mjs`）**：`--secrets-file` 中**只允许**出现已声明在构建产物 `.cloudflare/output/v1/workers/default/worker.config.json` 内的 secret 键名；混入 `SITE_URL`、`MEDIA_TEXT_PROVIDER`、`RATE_LIMIT_MCP_MAX`、`SANDBOX_IMAGE` 等未声明键会直接报错 `Remove undeclared keys from --secrets-file.`。先运行 `pnpm run deploy:check` 查看当前构建实际要求的 secret 键清单。

### 3.1 已声明运行时 Secrets（可写入 `--secrets-file` / `.dev.vars`）

| Secret 键名 | 何时声明于 `worker.config.json` | 说明 |
| --- | --- | --- |
| `DEMO_ACCESS_CODE` & `SESSION_SECRET` | **默认首次部署即必填** | 所有默认构建均声明这两项（彼此独立的随机串，长度 ≥ 24 / ≥ 32 字符） |
| `VERSION_READ_TOKEN` | 仅当 `site.config.json` 开启 `testProtection: true` | 受保护模式下校验 `/api/version` 所需的 32+ 字符令牌 |
| `TURNSTILE_SECRET_KEY` | 构建期设置了 `STARTER_TURNSTILE_SITE_KEY` 时 | Cloudflare Turnstile 标准 `siteverify` 服务端密钥（10 秒 fail-closed，严查 `action` 与 `hostname`） |
| `BF16_API_KEY` | 构建真实媒体使用默认 `textProvider: 'bf16'` 且配置了 `units['launch-assistant']` 或 `units['agent-api']` 时 | [BF16.ai](https://bf16.ai)（计费与活动以 BF16.ai 官网为准） |
| `OPENROUTER_API_KEY` | 仅当真实媒体配置了 `media.textProvider: 'openrouter'`（配显式 `media.openrouterModel`）且开启文本能力时 | 内置 OpenRouter 文本备选密钥（替代 `BF16_API_KEY`；仅限普通 Commerce 在线生成，站主工作室与 `acceptanceOnly` 模式禁用） |
| `EVOLINK_API_KEY` | 构建真实媒体且配置了 `units['launch-assistant']`、`image`、`video` 或 `tts` 时 | [EvoLink](https://evolink.ai) |
| `MEDIA_ACCEPTANCE_SUBJECT_HASH` / `MEDIA_ACCEPTANCE_TASK_KEY` / `MEDIA_ACCEPTANCE_QUOTE` | 仅当 `site.config.json` 设置 `media.acceptanceOnly: true` 时 | 单次验收闸门专用密钥（`template/media/config.ts`） |
| `MEDIA_OWNER_LOGIN_HASH` | 站主工作室模式（`pnpm media:owner`） | 64 位 SHA-256 站主解锁码哈希（由脚本自动管理） |
| `COMMERCE_AUTH_SECRET` | `STARTER_COMMERCE_ACTIVE=true` 时 | 必填 32+ 字符签名密钥 |
| `COMMERCE_GOOGLE_ID` | `STARTER_COMMERCE_GOOGLE_ONE_TAP=true` 时 | 公开的 Web 客户端 ID，需在 Google Cloud 登记授权 JavaScript 来源。单独启用 One Tap 无需密钥 |
| `COMMERCE_GOOGLE_ID` / `COMMERCE_GOOGLE_SECRET` | `STARTER_COMMERCE_GOOGLE=true` 时 | Google OAuth 凭证（回调 `<origin>/api/commerce/google/callback`） |
| `COMMERCE_REVIEW_OWNER` | `STARTER_COMMERCE_REVIEW=true` 时 | `/owner/directory` 站主运营与复核授权邮箱 |
| `COMMERCE_CATALOG` | 启用任意支付渠道或 `STARTER_COMMERCE_CATALOG=true` 时 | 商品目录 JSON（声明 `defaultProvider`、商品级 `provider`、`kind`：`subscription` \| `pack` \| `feature`、`amount`、`units`、`refs`） |
| `COMMERCE_EMAIL_FROM` / `COMMERCE_RESEND_API_KEY` / `COMMERCE_SMTP_RELAY_URL` / `COMMERCE_SMTP_RELAY_TOKEN` | 按开启的邮件开关（`STARTER_COMMERCE_EMAIL` / `RESEND` / `SMTP_RELAY`） | 启用任一邮件通道均需 `COMMERCE_EMAIL_FROM`；Resend/SMTP 密钥仅在对应开关开启时声明 |
| `WAFFO_MERCHANT_ID` / `WAFFO_PRIVATE_KEY` / `WAFFO_STORE_ID` / `WAFFO_WEBHOOK_PUBLIC_KEY` | `STARTER_WAFFO_ENABLED=true`（自定义公钥需加 `_CUSTOM_WEBHOOK_KEY=true`） | [Waffo Pancake](https://waffo.ai)；Webhook：`/api/commerce/webhooks/waffo` |
| `DODO_API_KEY` / `DODO_WEBHOOK_SECRET` / `DODO_BUSINESS_ID` | `STARTER_DODO_ENABLED=true`（或 `_KEEP_EXISTING`）时 | [Dodo Payments](https://dodopayments.com)；Webhook：`/api/commerce/webhooks/dodo` |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | `STARTER_STRIPE_ENABLED=true`（或 `_KEEP_EXISTING`）时 | Stripe Webhook 路径：`/api/commerce/webhooks/stripe` |
| `A7S_OWNER_EMAIL` | 只要 `analyticsAdmin.enabled: true`（即使 `read: false`）即声明 | `/admin` 唯一站主授权邮箱（`template/src/admin/bindings.ts`） |
| `A7S_STATS_API_KEY` | 仅当 `analyticsAdmin.enabled: true` **且** `analyticsAdmin.read: true` 时声明 | 工作区只读 Stats API 密钥（同时声明文本绑定 `A7S_SITE_ID`、`A7S_LIVE_VERIFIED_FROM`） |

### 3.2 编译期文本绑定与 `site.config.json` 开关（不可放进 `--secrets-file`）

| 绑定 / 配置项 | 来源 | 说明 |
| --- | --- | --- |
| `SITE_URL` | `site.config.json`（`seo.siteUrl`） | 编译为文本绑定，用于 `/robots.txt` 与 `/sitemap.xml` |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_HOSTNAMES` | 构建期 `STARTER_TURNSTILE_*` | 编译为文本绑定（`officialDemo: true` 时自动省略） |
| `publicAgentGuide`（`site.config.json`） | 默认 `false` | 控制是否匿名公开 `/agent.md` 能力发现文档 |
| `media.external`（`site.config.json`） | 默认 `false` | 开启 **`POST /api/v1/media/tasks`**（前缀 `/api/v1/media/*`）与 Streamable HTTP `POST /mcp`（需安装 `media` + `agent-api`、激活 Commerce 及对应权限的 `/account/apikeys`，旧版 `/account#keys` 自动重定向） |
| `media.rendererPoolSize`（`site.config.json`） | 默认 `4`（上限 `32`） | Cloudflare Containers `MEDIA_RENDERER` 并发渲染容器池大小 |

### 3.3 Cloudflare 资源绑定（在 `cloudflare.config.ts` 声明）

| 绑定名 | 类型 | 说明 |
| --- | --- | --- |
| `COMMERCE_DB` / `MEDIA_OWNER_DB` / `RATE_LIMIT_DB` / `WAITLIST_DB` | D1 数据库 | Owner 与 Commerce 须分库；生产 `/waitlist` 绑定 `WAITLIST_DB`（或复用 `COMMERCE_DB`） |
| `MEDIA_BUCKET` | 私有 R2 | 按用户隔离的私有上传与生成产物存储 |
| `COMMERCE_EMAIL` | Cloudflare Email Service | 默认首选邮件绑定（`STARTER_COMMERCE_EMAIL=true` 或 `STARTER_COMMERCE_MAIL_PROVIDER=cloudflare`） |
| `MEDIA_RENDERER` / `MEDIA_QUEUE` | Containers DO + Queue | 开启 Live Media + `launch-assistant` 时自动配置 |

### 3.4 可选扩展变量（生产使用前须自行在 `cloudflare.config.ts` 声明，切勿写入未声明的 `--secrets-file`）

> **推荐供应商（内置默认，绝不绑定）**：尚未指定供应商的模态默认使用内置 **BF16.ai**（文本/推理：OpenAI 兼容 `https://api.bf16.ai/v1`、Anthropic Messages `https://api.bf16.ai` 不加 `/v1`，内置 `BF16_BASE_URL` 仅填纯域名 `https://api.bf16.ai`；免 Key 实时模型与价格 `GET https://api.bf16.ai/v1/models`；索引 `https://bf16.ai/llms.txt`；官方 MCP `npx -y bf16-mcp-server`）与 **EvoLink**（多媒体生图/视频/语音：`https://api.evolink.ai`；实时价格 `https://api.evolink.ai/web/api/models/pricing`、`https://evolink.ai/llms.txt`、`https://evolink.ai/docs/llms.txt`、带 Key `GET https://direct.evolink.ai/v1/models`；官方远程 MCP `https://mcp.evolink.ai/mcp` 或 stdio `npx -y @evolinkai/mcp`）。普通 Commerce 文本生成已内置 **OpenRouter**（`media.textProvider: "openrouter"` + `media.openrouterModel` + `OPENROUTER_API_KEY`），多媒体也可按 `ProviderRegistry` 定制接入 **fal.ai** 或其他供应商（详见 [`START.md` 第 8 节](../START.md#8-live-ai-providers-official-mcp-discovery-owner-studio-and-serverless-containers)）。

以下运行期覆盖变量可在本地 `.dev.vars` 中直接使用；若需在 Cloudflare 生产环境覆盖，请先在 `cloudflare.config.ts` 显式添加对应 `bindings.text(...)` / `bindings.secret()` / DO 绑定：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `BF16_BASE_URL` / `BF16_MODEL` | `https://api.bf16.ai` / `deepseek/deepseek-v4.1-flash-uncensored` | OpenAI / Anthropic 兼容网关地址与默认文本模型（站主模式锁定） |
| `EVOLINK_BASE_URL` | `https://api.evolink.ai` | 多模态网关地址（站主模式锁定） |
| `MEDIA_TEXT_PROVIDER` / `MEDIA_IMAGE_PROVIDER` / `MEDIA_VIDEO_PROVIDER` / `MEDIA_TTS_PROVIDER` | `bf16` / `evolink` | `src/media/ai/registry.ts`（`ProviderRegistry`）策略名（默认模型：`doubao-seedream-5.0-flash`、`wan2.6-text-to-video`、`qwen-audio-3.1-tts-flash` / 站主模式 `doubao-seed-audio-1-0`） |
| `RATE_LIMIT_{SESSION,OWNER_SESSION,MEDIA_API,MCP,WAITLIST}_{MAX,WINDOW}` | `20/60`, `10/60`, `60/60`, `60/60`, `5/60` | 各接口桶滑动窗口限流覆盖值 |
| `WAITLIST_ALLOW_MEMORY_PREVIEW` | 仅回环地址 | 无 D1 时的本地预览回退开关 |
| `SANDBOX_IMAGE` / `SANDBOX_SESSION_ID` / `SANDBOX_RUNNER_TOKEN` / `SANDBOX_CONTAINER` | `docker.io/cloudflare/sandbox:latest` / `default` / dry-run | 可选 `--add sandbox` 调用侧绑定；生产真实隔离执行须配套部署 `@cloudflare/sandbox` Durable Object Runner（见 `sandbox/runner-do.example.ts`） |
| `RUNTIME_CONFIG_MASTER_KEY` | 未设 | 可选 `v1.2.0` 主密钥（≥32 字符 / 32 字节十六进制），用于 AES-256-GCM 加密 D1 动态配置与敏感字段 |
| `ADMIN_AGENT_ENABLED` | `'true'` | 可选 `v1.2.0` 控制面开关（设为 `'false'` 关闭 `/api/owner/agent/mcp` 与 Admin Agent；构建期可设 `STARTER_ADMIN_AGENT_ENABLED=false`） |
| `COMMERCE_REDEEM_ENABLED` | `'false'` | 可选 `v1.2.0` 前台兑换码核销开关（构建期可设 `STARTER_COMMERCE_REDEEM=true`，也可在管理后台动态设置中切换） |
| `COMMERCE_COOKIE_PREFIX` | 自动推导 | 可选 `v1.2.0` 白标会话 Cookie 前缀覆盖（自动保留 `starter_account` 旧前缀兼容读取） |
| `BRAND_NAME` / `BRAND_LOGO_URL` / `SUPPORT_EMAIL` | 未设 | 可选 `v1.2.0` 白标品牌名、Logo 地址（仅支持 PNG/WebP）与客服邮箱 |
| `SUPPORT_CHAT_PROVIDER` / `CRISP_WEBSITE_ID` / `TAWK_PROPERTY_ID` | `'none'` / 未设 | 可选 `v1.2.0` 在线客服插件提供方（`none` \| `crisp` \| `tawk`）及对应站点/属性 ID |
| `OPS_NOTIFY_DISCORD_WEBHOOK_URL` | 未设 | 可选 `v1.2.0` Discord 频道 Webhook 地址，以嵌入卡片发送运营告警（亦可在后台动态设置中加密保存） |
| `COMMERCE_CF_EMAIL_ACCOUNT_ID` | 未设 | 可选 `v1.3.0` 32 位十六进制 Cloudflare Account ID，用于 Email Sending REST API 回退发信（需与 `COMMERCE_CF_EMAIL_API_TOKEN` 配对） |
| `COMMERCE_CF_EMAIL_API_TOKEN` | 未设 | 可选 `v1.3.0` 最小权限 Cloudflare API 令牌（仅授予 `Account · Email Sending · Edit`，切勿复用 `CLOUDFLARE_API_TOKEN`） |
| `EMAIL_ALIAS_NORMALIZATION_ENABLED` | `true` | 可选 `v1.3.0` 白名单邮箱别名归一化（折叠 Gmail/Googlemail 点号与 `+tag`，保留老用户原 `login_hash`） |
| `AUTH_BLOCKED_EMAIL_DOMAINS` | 未设 | 可选 `v1.3.0` 逗号分隔额外一次性邮箱域名，仅拦截免费迎新积分（绝不拦截付费结账） |
| `SIGNUP_BONUS_ENABLED` | `false` | 可选 `v1.3.0` 默认关闭的验邮后终生单次新人积分礼遇开关 |
| `SIGNUP_BONUS_CREDITS` | `20` | 可选 `v1.3.0` 每个已验证规范邮箱指纹发放的新人礼遇积分数 |
| `SIGNUP_BONUS_EXPIRY_DAYS` | `30` | 可选 `v1.3.0` 新人礼遇积分批次有效天数 |
| `SIGNUP_BONUS_DAILY_CAP` | `200` | 可选 `v1.3.0` 新人礼遇每日（UTC）发放上限（`0` 为不限） |
| `CRISP_IDENTITY_SECRET` | 未设 | 可选 `v1.3.0` Crisp HMAC-SHA256 身份签名密钥（仅对已验邮真实会话签发，View-As 下自动屏蔽） |
| `TAWK_API_KEY` | 未设 | 可选 `v1.3.0` Tawk.to Secure Mode 签名密钥（仅对已验邮真实会话签发，View-As 下自动屏蔽） |

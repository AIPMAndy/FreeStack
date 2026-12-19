# 接入 A7s Analytics 并让本机 Agent 帮你看数据改版

[English](growth.md)

## 已有站

先在本机预览原站，再从 FreeStack 仓库根目录运行 `pnpm growth site --target ../existing-site`。
检查输出中的框架、已有统计和文件位置。比如文档工具可把核心行为路径设为首页访问 →
`draft_created`（服务端确认保存）→ `draft_exported`（浏览器接收完整导出）。
先与站主确认动作和行为路径，沿用已有事件名、同意机制、代理和其他统计。拒绝时运行
`pnpm growth site --target ../existing-site --decision skip`，原站照常预览。

| 诊断 | 处理 |
| --- | --- |
| `single_static_tag` | 对照获批域名在 A7s Analytics「安装」页的公有站点键和无 Cookie 设置，并确认渲染后只有一个标签。 |
| `duplicate_a7s_tags` | 检查列出的路径和行号，确认共享布局和页面是否重复挂载。同一个页面保留一份获批标签。 |
| `conflicting_a7s_configuration` | 按列出的文件、行号或差异字段核对域名和安装设置，纠正各处配置后重新诊断。 |
| `a7s_configuration_unverified` | 展开环境变量、代理和条件布局，分别检查同意与拒绝时渲染的页头。确认站点键后再复用，避免另外加打一份。 |

只有唯一静态标签与授权参数匹配时，下面的命令才返回 `reuse_existing_a7s`。命令不修改已有文件。请将占位站点键替换为获批安装页上的公有值。

```sh
pnpm growth site --target ../existing-site --decision authorize \
  --domain preview.example.org --site-key s_REPLACE_WITH_PUBLIC_SITE_KEY --cookieless true
```

对没有 A7s Analytics 安装的新站点，可把新适配器放在现有前端能加载的位置，避免修改其他统计。

```sh
pnpm growth site --target ../existing-site --decision authorize \
  --domain preview.example.org --site-key s_REPLACE_WITH_PUBLIC_SITE_KEY --cookieless true \
  --events draft_created,draft_exported --landing / --tag-file public/starter-a7s.mjs
```

在现有同意门禁后调用 `start(consentGranted)`，在原业务成功分支调用
`track('draft_created', localOperationKey)`。操作键只在本机用于去重，跨刷新时由产品自身状态判定是否已经完成。
拒绝时不会加载标签。撤回同意后，由原站使用关闭采集的状态重新加载页面。
由 FreeStack 创建的适配器可以用 `--decision disable --tag-file public/starter-a7s.mjs` 关闭。
手工或已定制标签按原站的同意和部署设置处理。[A7s Analytics 官方接入指南](https://a7s.ai/agent.md)

## 用 FreeStack 生成的新站

先打开预制样例，并在本机预览进入 A7s Analytics 接入管理。获批后在隔离部署域名配置 A7s Analytics，
用该域名在「安装」页核对公有站点键。对生成目录执行上面的授权命令，省去
`--tag-file` 和 `--events`。若返回 `a7s_module_required`，从 `a7s-builder` 仓库根目录执行
`pnpm create:starter --target ../my-product --add a7s`，再预览与授权。
若返回 `existing_configuration_requires_review`，按输出的字段核对原配置和获批站点，
确认并明确编辑旧设置后再执行。禁用选项保留站点设置，便于同一个注册下次授权。

默认行为路径为首页 → `demo_sample_ready` → `asset_download_success`。
样例就绪只说明浏览器打开预制结果。导出只说明完整素材已交给浏览器。
旧项目升级时核对 Cloudflare 中的 `A7S_DOMAIN` 绑定和 `analytics.domain`。
生产访客页面没有站主管理入口。普通开发验证使用本机替身，真实收集在隔离部署域名核对。

## 核对真实事件

`pnpm growth read-event --config /path/to/local-read.json` 使用站主已授权的汇总读取凭据。
本机配置填写 `read: "authorized"`、`siteId`、`domain`、`event`、`from`、`to`。
在本机通过环境变量 `A7S_STATS_API_KEY` 提供权限相符的密钥。
按 API 原样填写站点 ID，保留大小写及原有的 `st_` 前缀。CLI 要求 ID 与域名唯一匹配，
并核对两个统计响应的站点、日期和时区。若返回 `invalid_site_id`，请检查 ID 是否能作为
单个 URL 路径段。若站点不可用或授权结果存在歧义，请核对已获批注册的站点 ID 与域名。

真人与 AI 的事件次数来自 `metric=events`。其他机器人的过滤后访次单独显示。
采集返回 HTTP 202 后仍要等待写入。相同问题至少间隔 30 秒再次查询，避免读取缓存，
并留出额外的采集延迟。零次数时，可用同一时段检查站点安装状态和机器人访次。
次数、访次和漏斗人数分别核对。缺权限、原始数据保留窗口或查询配额时，按返回状态处理。
[Stats API 文档](https://a7s.ai/docs/api.md)

## 让本机 Agent 按数据出改版

用现有本机 Agent 运行 `pnpm growth cmo --config /path/to/local-goal.json`。
由站主决定运行频率，关机时暂停。配置包含授权站点、首页路径、完整日期范围、
`minimumLandingViews`、`targetEventsPerLandingView` 和 `activation`。如果已有发布，
用 `lastRelease` 记录站主确认的线上版本和日期。用同一事件口径比较完整发布前后窗口，
样本或历史证据不足时停在相应状态。

| 目标 | 事件和配置 |
| --- | --- |
| 预制体验 | `demo_sample_ready` 和 `eventMeaning: "prebuilt_sample"` |
| 素材交付 | `asset_download_success` 和 `eventMeaning: "asset_delivery"` |
| 真实生成 | 站主验证过的独立成功事件和 `eventMeaning: "real_completion"` |

真实生成示例。只在已经获批的站点、实际服务返回可用结果后，用现有标签发送：

```js
window.a7s?.('studio_render_completed', { real_completion_v1: true })
```

在 CMO 配置中加上 `"activation": "studio_render_completed"`、
`"eventMeaning": "real_completion"` 及
`"realCompletion": { "ownerVerified": true, "verifiedFrom": "2026-12-01" }`。
日期应是核验埋点后的首个完整站点日。回读时用 `event` 代替 `activation`。
两者只取带 `real_completion_v1` 属性键且无旧 `mode` 属性的记录。
旧事件缺来源标记、带 `mode=demo` 的事件和下载均无法计入真实完成。
若属性过滤被 API 拒绝，应核对原始数据保留和过滤支持。选用验证日期之前的数据时会提示证据不足。

有机会时，让本机 Agent 在隔离分支准备可审的改动预览，执行
`pnpm growth preview --target ../private-test-checkout --config /path/to/local-draft.json`。
获得仓库权限和草稿授权后，再以已复核 SHA 执行 `pnpm growth draft`。
内部验收可在同一份本机配置中加上 `draftTitle` 和 `draftBody`，例如：

```json
{
  "draftTitle": "[仅内部验收 · 合成数据 · 不可上线] 样例按钮文案",
  "draftBody": "仅用于内部流程验收。使用合成数据，不可上线。\n\n隔离预览和本机测试通过。"
}
```

同一分支重试只读回已有 PR。已关闭的 PR 会提示复核，仍开放的草稿保留原文案。
真实发布由站主决定。统计、凭据和客户内容不进入应用分发、草稿或外部报告。
[草稿字段与可复现用例](growth.md#preview-and-draft)

# Launch Studio

[English](README.md)

本项目由 FreeStack 生成。在当前目录使用 Node 24 LTS+（兼容 Node 26 LTS，`>=24.0.0`）和 pnpm 10.34.5。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端显示的本机地址。完整发布助手可点「填入示例」→「预览样例」，播放带英文字幕的 15 秒配音短片，下载海报、VTT 字幕或整包 ZIP。精简项目只显示已安装的工具。样例均为预制，无需模型密钥。

## 站主工作室

使用独立自建站的完整预设时，先运行 `pnpm media:owner --dry-run` 检查本地项目。按[站主启用说明](media/owner-setup.md)，使用已授权的 Cloudflare 配置和自己的 BF16.ai、EvoLink 密钥。两把密钥仅存放在仓库外、权限为 `0600` 的私密 JSON 中，别发进对话或填进网页。

部署前确认云资源费用。打开返回的 `studio` 地址，用本机 `credential` 文件里的一次性站主码解锁，逐次确认模型费用。无需顾客登录或购买积分。所有官方演示仅展示预制样例。

## 账户与积分

在另一个面向顾客的项目中，安装 `commerce` 或 `credit-packs` 后，运行 `node commerce/local.mjs`，打开 `/account` 本地预演，结账保持关闭。登录、余额、文件和 Agent 密钥见 `commerce/setup.zh-CN.md` 与 `commerce/resources.zh-CN.md`。[顾客媒体服务](media/setup.md)按站内积分价格结算，预制样例免费。

## Cloudflare

本机运行 `pnpm typecheck` 和 `pnpm run deploy:check --profile default`，核对 Worker 名称、绑定和[部署清单](cloudflare.zh-CN.md)。每个环境使用独立 Worker，续跑时沿用原名称、授权配置和本地资源记录。获准部署后，通过 `GET /api/version` 核对来源提交、版本和标签。

## 预览后接入 A7s Analytics

安装 `a7s` 后，可在本机预览或登录 Demo 后打开「行为分析示例」`/analytics-preview?lang=zh`。示例使用固定样本，复制接入任务不会授权。`/admin` 读取真实报表需单独授权站主，并在 Worker 保管只读密钥。站主可以跳过采集，或为
已授权的站点在 `site.config.json` 设置 `analytics.enabled`、`analytics.domain`、
`analytics.siteKey` 和与站点一致的 `analytics.cookieless`。每个环境使用实际部署域名和
独立站点键。把 `enabled` 设为 `false` 可关闭。

默认行为路径为首页访问 → `demo_sample_ready` → `asset_download_success`。预制样例就绪后
记录 `mode=demo` 和约定的 `feature`。浏览器收到完整素材并发起下载后记录 `mode=demo`
和 `asset`。同一次预览的同一素材只报一次。浏览器无法确认保存对话框和最终路径。
真实生成应使用独立的完成事件。

参考 [A7s Analytics 接入指南](https://a7s.ai/agent.md)、[MIT 许可证](LICENSE)和
[预制素材版权说明](https://github.com/AIPMAndy/FreeStack/blob/main/template/public/sample/MEDIA-LICENSE.txt)。

## 验证和续跑

安装项目依赖后，先运行一次 `pnpm exec playwright install chromium` 准备本机浏览器。
`pnpm test` 会构建 Worker、检查类型、运行已安装的账务和媒体用例，再执行浏览器 E2E。
完整媒体预设的离线渲染断言需要 Python 3、带 libass 的 FFmpeg 和 ffprobe。
测试使用本机隔离夹具。

也可单独运行 `pnpm test:e2e`。每次使用独立回环端口和临时登录凭据，
截图位于 `test-results/`。

中途失败时按[部署与恢复](cloudflare.zh-CN.md)续跑。上传后还要核验生效版本、队列消费者和渲染容器。

| 动作 | 核对方式 |
| --- | --- |
| 生成 | 打开标有预制样例的预览，核对 `demo_sample_ready` 样例次数。 |
| 导出 | 保存完整 ZIP，确认 `asset_download_success` 增加 1。重复导出同一预览的同一素材，确认计数不变。 |

可在授权测试站的 A7s Analytics 事件页读取前后计数，或用授权只读凭据查询 A7s Analytics 的
`GET /api/sites/{site_id}/stats/timeseries?period=today&metric=events&filter=event:is:asset_download_success`。
该接口返回真人和常规 AI 的事件次数。自动化浏览器也可能归入 `ai-readers` 里按事件过滤的
其他机器人访次。次数为零时，应在安装页独立核对安装状态。两次读取使用相同时间范围。
相同 Stats API 查询至少间隔 30 秒，并留出采集写入的时间。共享验收只保留脱敏计数和
Worker 版本。本机回环地址使用模拟脚本验收。

## 受保护测试 Worker

样例媒体默认公开。独立测试站在 `site.config.json` 中设置 `testProtection: true`。官方演示还需 `officialDemo: true`。分别设置随机的 Worker 密钥 `DEMO_ACCESS_CODE`（至少 24 字符）与 `SESSION_SECRET`（至少 32 字符）。
首轮部署的秘密文件增加一个随机的 `VERSION_READ_TOKEN`（至少 32 字符）。
素材预览、原文件和下载都需要通过登录。`GET /api/version` 接受签名会话或只读版本
Bearer token。核对受保护版本时，在本地环境设置
`STARTER_VERSION_READ_TOKEN`，以便部署前后核验版本。

登录页面及其必要前端资源仍可访问。`publicAgentGuide` 决定是否公开 `/agent.md`。
Agent 可发送 `Accept: text/markdown`，网页内也可展开和复制同一份说明。
Agent API 模块提供 REST 和 `/mcp` Streamable HTTP，复用同一签名会话和预制样例。

## 公开页面的语言路径（可选）

默认仍然读取 `?lang=` 和浏览器偏好。要让已经翻译的页面拥有独立网址，请在现有 `site.config.json` 的 `seo` 字段中填写正式站点的 HTTPS 域名 `siteUrl` 并添加 `localePaths`。例如下面的片段只为首页、定价页和隐私页开启指定语言。

```json
{
  "siteUrl": "https://product.example",
  "localePaths": { "/": ["zh"], "/pricing": ["zh", "ja"], "/privacy": ["zh"] }
}
```

启用前先确认目标页面已经安装，并填写有效的 `seo.siteUrl`。缺少站点域名时永久跳转仍会生效，但规范地址和多语言标注会缺失。自定义路由可在 `head` 回调中使用 `src/route-head.ts` 的 `routeHead({ match, ...input }, copy)`，让浏览器前进、后退时的页面标题和规范地址跟随目标路由。旧的 `publicHead(input, copy)` 仍可使用。

重新构建并预览。无前缀路径固定为英文，`/zh` 和 `/zh/pricing` 固定为中文。原来的 `/pricing?lang=zh&plan=pro` 会 301 跳到 `/zh/pricing?plan=pro`。发布前检查规范链接、hreflang、站点地图和永久跳转。切换已配置页面的语言会打开对应文档。

可配置首页、`/privacy`、`/terms`、`/refund`，安装营销模块后还可选 `/landing`、`/pricing` 和 `/waitlist`。只列出已实际翻译的语种，模板中部分法律文本仍使用英文回退。未列出的语种继续支持查询参数，不加入语言标注。独立文章、工作台、登录、支付及 API 路径保持原样。自定义首页请用 `publicHref` 生成链接。增装营销模块时，生成器只会更新与已知官方版本逐字节一致的 `src/router.tsx` 和 `src/locale-paths.ts`。如果你改过这些文件，请手动核对重复查询参数的处理。

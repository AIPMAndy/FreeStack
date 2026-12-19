# 站主分析工作台

[English](analytics-admin.md) · [采集与同意设置](growth.zh-CN.md)

## 先看示例，再决定是否接入

FreeStack 的完整预设已包含 `a7s` 模块。若初次生成时跳过了，在 `a7s-builder` 仓库根目录执行
`pnpm create:starter --target ../my-product --add a7s`。
生成器会保留已有文件。早期版本需另行检查并合入 `src/server.ts` 和 `cloudflare.config.ts` 的变更。

登录 Demo 或使用不设保护的本地预览后，打开 `/analytics-preview?lang=zh`。
无需配置 Access、工作区密钥或模型凭据。示例只用浏览器内的合成数据，CSP 禁止网络读取。
可以切换时间和曲线，用方向键查看单日数据，展开来源渠道查看依据，再把复盘任务复制给本机 Agent。
点“接入 A7s Analytics”，填写自建站的完整主机名（例如 `studio.example.org`），点“复制接入任务”。
任务包含该域名、配置项、密钥名称和本机测试步骤，仅用于起草变更。请勿填入密钥、网址参数或邮箱。
点“暂时跳过”即可关闭接入说明。`/starter-owner` 仍只供本地开发使用。

页面均支持 `lang=en|zh|ja|ko|de|fr|es|pt`。官方演示只展示示例。手机上从左上角菜单返回工作台。

## 指定唯一站主

保留 `site.config.json` 现有设置。将 `analytics.domain` 配置成完整小写 HTTPS 主机名，
不带协议、路径和端口。即使关闭采集，它仍用于绑定 `A7S_DOMAIN`。
新增顶层 `analyticsAdmin` 对象，两种方式任选一种。

* **已有账户**。Commerce 账户服务已启用时，使用
  `{"enabled":true,"auth":"account","read":false}`。
  在 `/account` 使用指定邮箱登录，选中个人账户。Worker 校验已部署的 Commerce 环境和来源、
  当前浏览器会话、个人账户所有权以及指定邮箱的登录指纹。团队角色、Agent 令牌或其他个人账户均无权读取。
* **Cloudflare Access**。使用
  `{"enabled":true,"auth":"access","team":"TEAM_SLUG","aud":"APPLICATION_AUD","read":false}`。
  `team` 仅填团队子域前缀，`aud` 填应用的 64 位十六进制受众标识。
  使用同一个自托管应用保护精确主机上的 `/admin` 和 `/api/admin/analytics`，两条路径共用 AUD。
  访问策略仅允许站主。公开产品和示例页面留在应用外。
  Worker 按 [Access 应用令牌规则](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
  校验团队公钥签名、签发方、受众、有效期和邮箱，公钥最多缓存一分钟。

在批准的部署环境中将 **`A7S_OWNER_EMAIL`** 存为 Worker Secret。
上述配置生成 `A7S_ADMIN_AUTH`，Access 方式还生成 `A7S_ACCESS_TEAM` 和 `A7S_ACCESS_AUD`。
每个主机使用单独授权的部署。无需更改原有登录、计费或采集设置。

直接打开 `/admin?lang=zh`。启用 Access 的自建站也可在工作台或示例中点“站主登录”。页面和统计接口分别检查授权。
只有通过站主认证，`GET /api/config` 才返回 `canAdmin: true`。
公开配置请求可能收不到 Access 断言，Worker 也可验证请求携带的已签名 `CF_Authorization` Cookie。
二者都没有时，站主直接进入 `/admin`。Demo 访问码不能授予站主权限。
返回 403 时先核对身份和主机。退出时使用对应的账户或 Access 注销功能。

## 读取现有站点

1. 核准已登记域名及区分大小写的 API 站点 ID。另行保管公开安装标识。
   填写 `analyticsAdmin.siteId`（`A7S_SITE_ID`），将 `analyticsAdmin.read` 设为 `true`。
2. 在 A7s Analytics 设置 → API Keys 选择已获授权的工作区只读密钥。
   此密钥可读取整个工作区，只能存为 Worker Secret **`A7S_STATS_API_KEY`**。
   禁止写进源码、日志、浏览器表单或 Agent 任务。无需服务端采集密钥或分享令牌。
3. 在生成项目执行 `pnpm typecheck` 和 `pnpm deploy:check`，后者只做本地预检。
   完成另行授权的部署和绑定后打开 `/admin`。与 A7s Analytics 核对域名和时区。
   采集和同意设置按[安装指南](https://a7s.ai/agent.md)单独验证。

将 `read` 改为 `false` 并重新部署，可暂停读取，保留站主接入页面。
将 `enabled` 改为 `false` 并重新部署，可关闭站主授权。另行删除不用的 Worker Secret、撤销废弃密钥。
采集另有独立开关。未过期的 Access 令牌可能仍可验签，紧急停用时应同时撤销身份提供方和 Access 会话，
并关闭 Worker 站主绑定。

## 怎样看数据

Worker 仅调用[只读 API](https://a7s.ai/docs/api.md)，要求站点 ID 和域名唯一匹配，
每份报表都校验站点、时区和日期。可选最近 7、14 或 30 个已结束的本地自然日，
对比紧邻的等长前期。每次读取都重新确认站点权限，同一 Worker 实例可在 30 秒内复用完整报告。
一次未命中缓存的读取最多消耗工作区 19 次 API 请求，不自动轮询。
限频时按倒计时等待。缺失项或横线表示不可用。超出原始事件保留期时可缩短时段，按日汇总的独立访客为估算值。

* **收到素材的访客**取整个时段的 `top.visitors`，同时筛选 `event:is:asset_download_success`
  和 `lens=human`。数据缺失或相互矛盾时隐藏该人数。不会累加每日访客数。
  [免 Cookie 标识](https://a7s.ai/docs/privacy-options.md)在 UTC 零点轮换，跨日回访可能重复计算。
* **素材交付**统计完整文件到达浏览器的次数，无法确认是否保存到本地。
  **预制样例打开**按 `demo_sample_ready` 计次。人类操作、AI 请求、AI 引荐访客与其他机器人访问分开显示。
  仅当 `hasRevenue` 成立且接口报告美元净额时显示收入。
* **已核验的真实生成**只用于非 Demo 部署。先审核真实成功处理函数，再把首个已核准的完整本地日期写入
  `analyticsAdmin.verifiedFrom`（`A7S_LIVE_VERIFIED_FROM`，格式 `YYYY-MM-DD`）。
  所选时段必须全部满足条件。读取 `studio_render_completed` 时要求存在 `real_completion_v1` 属性且排除
  携带 `mode` 的记录。参见[埋点校验约定](growth.zh-CN.md)。开启面板不会新增埋点。
* **下一步建议**比较访客最多的三个渠道每百次人类浏览对应的交付次数。
  仅在报告完整、至少两个渠道各有 100 次浏览和正交付数、较低比值不足较高比值的 80% 时提示差异。
  相对差距按（1 − 较低比值 ÷ 较高比值）计算，使用未四舍五入的数据。
  有人类交付却没有人类样例打开记录时，先核对埋点启用时间和同意设置，暂停渠道实验建议。
  渠道内的首要会话入口只用于排查，无法证明交付来自该页面。优先检查该页面和手机端下载入口。
  仅展示允许公开的固定路径和标准维度。原始引荐地址、访客标识和客户信息均不会返回浏览器。

复制的任务包含展示的汇总依据。交给任何 Agent 之前先自行核对。
工作台不会运行 Agent、发布内容、创建站点或漏斗，也不会调用付费模型。

## 本地复验

在 FreeStack 仓库执行 `pnpm test`，覆盖本地签名的 Access 令牌、个人会话和模拟统计接口。
在新生成且已安装 `a7s` 的项目执行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、
`pnpm deploy:check` 和 `pnpm exec playwright test tests/admin.spec.ts`。
设置 `STUDIO_TEST_CHROME=true` 可使用隔离的已安装 Chrome。
将 `ANALYTICS_SCREENSHOTS` 指向仓库外目录可保存截图。
浏览器测试经过真实本机 Demo 登录与离线示例，站主视图使用本地拦截的模拟响应。
这些检查不包含线上身份提供方、实际部署或生产数据。

# 给邮箱登录加上 Google One Tap

[English](google-one-tap.md) · [返回账户设置](setup.zh-CN.md)

**只用 Cloudflare 邮箱链接的站点可以跳过全文。** 选了 One Tap，访客可以在 `/account` 选择 Google 账号登录，关闭提示后也能继续用邮箱。需要从 Google Cloud 复制的只有 **Web 客户端 ID**。

**如何选 Google 登录按钮。** 单开 One Tap 时，Google Identity Services（GIS）按钮通过弹窗登录，结果由页面内的 JavaScript 接收。[Google 平台支持表](https://developers.google.com/identity/gsi/web/guides/supported-browsers)要求 iOS 上的 Google 登录按钮使用重定向模式。One Tap 提示本身的支持情况另列在表中。

有付费老用户、面向 iOS 用户或需要主动绑定账户的站点，建议同时开启原有的 Google OAuth 跳转登录。这样会保留 One Tap 提示，按钮改走跳转流程。两个 Google 入口使用同一个 Google 身份。即使邮箱地址相同，用邮箱登录也可能进入另一个账户。查看原有订单时，请沿用上次的登录方式。

## 1. 先确定要填的网址

让建站 AI 给出本站可直接复制的 **JavaScript 来源**。新站还没发布时，先确定计划使用的 HTTPS 地址。打开网站登录页，核对地址栏里的协议和完整主机名。去掉路径、参数和末尾的斜杠，保留非默认端口。

| 登录页地址示例 | Google Cloud 里填这一列 |
| --- | --- |
| `https://my-app.example.workers.dev/account?lang=zh` | `https://my-app.example.workers.dev` |
| 已自行接入域名的 `https://www.example.com/account` | `https://www.example.com` |

上表仅演示格式。默认发布脚本只接受本项目的 `https://<Worker 名>.<子域>.workers.dev`。已登录 Cloudflare 时，可在生成项目中运行 `pnpm run deploy --profile default --discover-url` 查看 `origin`。它要与浏览器实际来源、`STARTER_COMMERCE_ORIGIN` 和该环境的 D1 标记一致。若不一致，先核对站点环境，别直接改数据库。

## 2. 选择项目并设置授权页面

打开 [Google Auth Platform → 客户端](https://console.cloud.google.com/auth/clients)，点顶部项目名。选择本站的项目，或点「新建项目」，填项目名称，按需选组织和位置，点「创建」后切换到新项目。测试站和正式站建议分开用项目。

**已经看到「创建客户端」或客户端列表？直接去第 3 步。** 如果显示「尚未配置 Google Auth Platform」，点「开始」，依次完成[项目配置](https://developers.google.com/workspace/guides/configure-oauth-consent)。

1. **应用信息**。填访客能认出的产品名，选择可以接收用户反馈的「用户支持邮箱」，点「下一步」。
2. **受众群体**。公开网站选「外部」（External）。「内部」仅限所在组织，Personal 仅限创建者自己使用，选定后无法改成「外部」。
3. **联系信息**。填能收到 Google 通知的邮箱。
4. **完成**。站主阅读政策后自行决定是否同意，同意后点「继续」和「创建」。看到 Google Auth Platform 菜单后，进入「客户端」。

## 3. 创建 Web 客户端，复制 ID

1. 在[客户端](https://console.cloud.google.com/auth/clients)点「创建客户端」→「应用类型」→ **Web 应用**。已有本站的 Web 客户端时，点其名称编辑，保留原有配置。
2. 在「名称」里填方便自己辨认的名字，例如「官网正式站 Web」。访客看到的产品名在第 2 步设置。
3. 页面有两个「添加 URI」。点上方 **已获授权的 JavaScript 来源** 下的「添加 URI」，粘贴第 1 步的完整来源。`www.example.com` 和 `example.com` 是不同来源。
4. 仅为 One Tap 新建客户端时，下方 **已获授权的重定向 URI** 留空。复用客户端时保留已有条目。点「创建」或「保存」。控制台提示设置可能需要 5 分钟到几小时才生效。
5. 从弹窗或客户端详情复制完整的 **客户端 ID**（Client ID），包括 `.apps.googleusercontent.com` 后缀。不要复制项目编号、客户端密钥或下载的整份 JSON。

[Google 的 Web 配置说明](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)区分了 JavaScript 回调和重定向。FreeStack 的 One Tap 在页面内接收登录结果。仅当另开跳转登录或主动绑定已有邮箱账户时，才需要 `STARTER_COMMERCE_GOOGLE=true`、`COMMERCE_GOOGLE_SECRET` 和重定向 URI `<origin>/api/commerce/google/callback`。相同邮箱不会自动合并账户。

## 4. 把客户端 ID 接到 FreeStack

沿用本站的 Commerce 环境（`STARTER_COMMERCE_ACTIVE=true`、模式、来源、D1 和身份密钥），保留邮箱通道。使用 Cloudflare 发信时保留 `STARTER_COMMERCE_EMAIL=true` 和 `COMMERCE_EMAIL_FROM`。

1. 把下例中的字段合入原有部署文件，替换示例值。**保留其他字段，避免整份覆盖。** 用仓库外权限为 `0600` 的 JSON 文件，字段间用逗号分隔。已有同名字段时先确认复用同一 Web 客户端。不要把配置文件发给 AI 或提交到 Git。

   ```json
   {
     "COMMERCE_GOOGLE_ID": "替换为完整的 Web 客户端 ID"
   }
   ```

2. 在生成项目目录、原有构建环境中运行以下命令。`SECRET_FILE` 指向上一步的完整文件。若尚未设置，可将 `export SECRET_FILE="/path/to/site.secrets.json"` 换成实际路径后执行。自动发布时，也要在执行构建的任务里设置开关，不要把开关放进 JSON 或 `.dev.vars`。

   ```sh
   export STARTER_COMMERCE_GOOGLE_ONE_TAP=true
   pnpm run deploy:check --profile default --secrets-file "${SECRET_FILE:?请先设置部署配置文件的路径}" && echo "本地预检通过"
   ```

3. 确认命令输出的 `Bindings require` 中有 `COMMERCE_GOOGLE_ID`，且最后显示 **本地预检通过**（退出码为 0）。构建成功后还会检查配置文件。预检不会发布，也无法验证 Google 端的来源或 ID 是否正确。
4. 站主确认发布后，在同一环境按项目既有流程发布，继续使用该文件。浏览器会收到公开的客户端 ID。

需要关闭时，先撤下构建开关。若也未启用跳转登录，从部署文件中移除这个 ID，再按原流程预检和发布。

## 5. 验收登录，再向公众开放

1. 打开本站 `/api/commerce/status`。应看到 `status` 为 `ready`、`canEmail` 为 `true`、`googleOneTapClientId` 与客户端 ID 相同。`canGoogle` 只表示跳转登录，单开 One Tap 时可以没有。
2. 在浏览器已登录 Google、网站未登录的状态下打开 HTTPS 站点的 `/account`。选择 Google 账号并同意后，应进入账户页，全程无需收邮件。
3. 另开未登录的站点会话，关闭或忽略提示，确认可以收取并使用邮箱链接。
4. 准备对外开放时，在[品牌塑造](https://console.cloud.google.com/auth/branding)核对应用名称、支持邮箱、公开主页、隐私政策和适用的服务条款。授权网域填自己能验证的域名，例如 `example.com`。按[验证中心](https://console.cloud.google.com/auth/verification)提示完成必要的域名和品牌验证。
5. 在[目标对象](https://console.cloud.google.com/auth/audience)核对「外部」。正式项目准备好后由站主点「发布应用」（Publish app）并确认，检查状态为「正式版」（In production）。[品牌验证与发布](https://developers.google.com/identity/verification/authentication-verification)可能还需单独完成。

| 遇到的情况 | 先检查这里 |
| --- | --- |
| Google 提示来源不匹配 | 对照第 1 步检查实际登录域名、所选项目和 Web 客户端。确认来源框没有 `/account`，保存后留出生效时间。 |
| 没有 Google 入口 | 先看状态接口。若缺少 ID，检查实际发布任务的构建开关和运行时绑定。本地 `node commerce/local.mjs` 的 HTTP 预览不启用 One Tap。 |
| 有按钮但没有弹窗 | 浏览器权限、Google 会话或刚关闭过提示都可能影响[提示展示](https://developers.google.com/identity/gsi/web/guides/features)。可直接点 Google 登录按钮，也能用邮箱。 |
| 提示测试用户受限 | 按 [Google 受众规则](https://support.google.com/cloud/answer/15549945)，仅用基础身份登录通常无需添加测试用户。若另申请了受限权限，按提示到「目标对象」→「测试用户」→「添加用户」填写测试邮箱并保存。One Tap 无需 Gmail 或网盘权限。 |

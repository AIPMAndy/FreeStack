# FreeStack v1.5：这个衍生版到底改了什么

FreeStack 是 [A7s Builder](https://github.com/A7s-AI/a7s-builder) v1.3.0 的独立 MIT 社区衍生版，由 **AIPMAndy** 维护。从 v1.4.0 起，它不再只是「换个名字的上游副本」：生成出来的产品在样式变量、浏览器存储、管理密钥、生成器身份、默认主题和命令行上都使用 FreeStack 自己的体系。v1.5.0 进一步带来全面的体验优化：增强的诊断、更强的测试覆盖、以及更严谨的版本同步。

## 自有命名空间

| 层面 | FreeStack v1.4 | 与上游的兼容 |
| --- | --- | --- |
| CSS 设计变量 | `--fs-*` 自定义属性 | 旧的 `--a7s-*` 别名已移除；语义变量（`--background`、`--primary` 等）仍是主层 |
| 浏览器存储 / Cookie | `freestack.theme.*`、`freestack_theme_*`、`freestack_admin_locale` | 升级后旧的 `a7s_*` 键会被忽略，主题偏好会安全重置 |
| 管理 Agent 密钥 | `fs_adm_<43 位 base64url>` | 迁移 `0013_freestack_admin_key_prefix.sql` 放宽 D1 CHECK，同时接受 `fs_adm_` 与旧 `a7s_adm_` 前缀；已签发密钥继续有效 |
| 生成器身份 | `starter.json` 与 `starter-meta.ts` 写入 `generator: "freestack"` | `upgrade` 与 `create --add` 继续接受旧的 `a7s-builder` / `a7s-starter` 项目 |
| 技能目录 | `freestack-site-admin`、`upgrade-freestack` | 升级计划会自动替换旧技能目录 |
| 本地凭据目录 | `~/.freestack/admin-sites.json`、`.freestack-owner/<host>/` | 旧的 `~/.a7s-builder/admin-sites.json` 可继续通过 `A7S_ADMIN_STORE` 环境变量指定；`.a7s-builder-owner` / `.a7s-starter-owner` 站主凭据仍可读取 |
| 运行时配置加密 | `freestack-runtime-config-v1` HKDF 标签 | 解密时会回退旧标签，历史密文可继续读取 |

## 签名默认主题：FreeStack 墨青

新项目默认使用 `freestack` 主题预设：雾白画布（`#F5F7F4`）、深墨青主色（`#0E5A4A`）、暖琥珀印记点缀（`#B45309`）、10px 卡片圆角、8px 控件圆角，并带配套深色模式。定义位于 `template/src/styles/presets.css` 与 `template/src/theme.ts`，`template/site.config.json` 默认选中它。10 套精选 DESIGN.md 主题与官方宣纸主题仍保留在主题画廊中。

## 一个入口：`freestack`

```sh
pnpm freestack info            # 版本、生成器标识、模板版本、仓库信息
pnpm freestack doctor          # 检查 Node 24+、仓库完整性、版本一致性、生成器与默认主题
pnpm freestack create --target ../my-product --preset launch-assistant --plan
pnpm freestack upgrade --target ../my-product --plan
```

`pnpm freestack` 即 `node scripts/freestack.mjs`；`freestack create` 转发到 `scripts/create.mjs`，`freestack upgrade` 转发到 `scripts/upgrade.mjs`。`info` 与 `doctor` 均支持 `--json`。原有 `pnpm create:starter`、`pnpm upgrade:starter` 保持不变。

## 保持不变的部分（以及原因）

- **MIT 许可与上游署名**：见 [`ATTRIBUTION.md`](../ATTRIBUTION.md)、[`LICENSE`](../LICENSE) 与 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)。
- **A7s Analytics 是可选第三方接入**：添加 `a7s` 模块后使用的 `A7S_*` 环境变量与 `a7s_visitor_id` 归因字段必须与外部 A7s Analytics 服务协议一致，仅是技术集成标识。
- **D1 表结构与模块契约**：69 种应用表、Commerce 63 张表与 37 个触发器、生成与升级保证不变。
- **旧项目可就地升级**：已有的上游 `a7s-builder` / `a7s-starter` 项目可通过 `pnpm freestack upgrade` 升级，并保留原站主凭据与 D1 中的加密配置。

## 发布记录

完整历史见 [`CHANGELOG.md`](../CHANGELOG.md)，从顶部 `v1.5.0`（体验优化与测试覆盖）与 `v1.4.0`（FreeStack 命名空间与墨青主题）开始读。

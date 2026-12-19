## Summary · 变更说明

<!-- Briefly describe what changed and why. / 简要说明改动内容与背景。 -->

## Related Issue · 关联 Issue

- Closes #

## Verification · 测试与验证

- [ ] `pnpm test` passes at repository root · 根仓单测全绿
- [ ] `website/` tests & build pass (if website or `START.md` touched) · 官网构建与测试通过
- [ ] Generated project smoke test passes (`lint`, `typecheck`, `build`, `test:*`, `deploy:check`) · 生成项目全链路校验通过

## Safety & Hygiene Checklist · 红线自检

- [ ] Official Cloudflare `cf` CLI only — zero `wrangler` references or config files added · 全程使用官方 `cf` CLI，零 `wrangler` 引入
- [ ] Zero real API keys, webhook secrets, personal local paths, or real cloud IDs committed · 零真实密钥、零本机路径、零真实云资源 ID
- [ ] Existing Commerce SQL migrations (`0001..0008`) untouched · 未修改既有 Commerce 编号迁移
- [ ] Updated `THIRD_PARTY_NOTICES.md` if new dependencies or visual assets were added · 如有新增依赖或素材已同步第三方声明

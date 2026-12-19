import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { baseAdminOperations } from '../template/src/admin/operations/base-operations.ts'
import { runAdminSettingTest } from '../template/src/admin/settings-test.ts'
import { renderMailTemplate } from '../modules/commerce/src/commerce/mail/templates.ts'

function readRepo(relPath) {
  return readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')
}

function mockExecutionContext(envOverrides = {}) {
  const capabilities = new Set(['admin.settings.read'])
  return {
    requestId: 'req-mail-preview-test',
    principal: {
      kind: 'human_owner',
      actorId: 'owner:test',
      userId: 'owner-user',
      roles: ['super_admin'],
      capabilities,
      authMethod: 'account_session',
      isEnvOwner: true,
    },
    channel: 'web',
    env: { BRAND_NAME: 'Lumen Studio', ...envOverrides },
    db: null,
    environment: 'test',
    origin: 'https://lumen.example.test',
    nowEpoch: 1_800_000_000,
    markAuditWritten() {},
  }
}

test('settings.mail_preview is a low-risk read operation and renders fixed-origin sandbox-safe HTML offline', async () => {
  const spec = baseAdminOperations.find(op => op.id === 'settings.mail_preview')
  assert.ok(spec, 'settings.mail_preview operation must be registered')
  assert.equal(spec.mode, 'read')
  assert.equal(spec.risk, 'low')
  assert.equal(spec.capability, 'admin.settings.read')
  assert.deepEqual(spec.http, { method: 'POST', path: '/api/admin/settings/mail-preview' })

  // Caller-supplied actionUrl is rejected by strictObject so external redirect targets can never be injected.
  assert.throws(() => spec.validateOnly({ kind: 'login', language: 'en', actionUrl: 'https://evil.example' }))
  await assert.rejects(() => spec.parseAndRun({ kind: 'login', language: 'en', actionUrl: 'https://evil.example' }, mockExecutionContext()))

  const result = await spec.parseAndRun(
    {
      kind: 'login',
      language: 'zh',
      brandName: '星舟工作室',
    },
    mockExecutionContext(),
  )
  assert.ok(result.output.html.includes('<table role="presentation"'), 'preview uses table-based email card layout')
  assert.ok(result.output.html.includes('max-width:560px'))
  assert.ok(result.output.html.includes('border-radius:18px'))
  assert.ok(result.output.html.includes('星舟工作室'))
  assert.ok(result.output.html.includes('https://lumen.example.test/account'), 'action URL is fixed to server origin')
  assert.ok(!result.output.html.includes('evil.example'))
  assert.ok(!result.output.html.includes('<script'))
})

test('commerce renderMailTemplate and calibrated fallback share the same 560px card shell', () => {
  const brand = { brandName: 'Lumen Studio', supportEmail: 'support@lumen.example.test' }
  for (const kind of ['login', 'password_reset', 'email_verify', 'team_invite', 'ticket_reply']) {
    const rendered = renderMailTemplate(kind, 'zh', { actionUrl: 'https://lumen.example.test/account', ...brand })
    assert.ok(rendered.html.includes('max-width:560px'))
    assert.ok(rendered.html.includes('border-radius:18px'))
    assert.ok(rendered.subject.length > 0)
    assert.ok(!rendered.subject.includes('{brand}'))
  }
})

test('test.mail connectivity probe uses white-label brand name in subject line', async () => {
  let sentPayload = null
  const env = {
    BRAND_NAME: 'Aurora Labs',
    COMMERCE_EMAIL_FROM: 'noreply@aurora.example.test',
    COMMERCE_MAIL_PROVIDER: 'cloudflare',
    COMMERCE_EMAIL: {
      async send(msg) {
        sentPayload = msg
      },
    },
  }

  const enRes = await runAdminSettingTest(env, null, {
    testId: 'test.mail',
    params: { to: 'founder@aurora.example.test' },
  })
  assert.equal(enRes.ok, true)
  assert.ok(sentPayload)
  assert.equal(sentPayload.subject, 'Aurora Labs · Test Email')

  const zhRes = await runAdminSettingTest(env, null, {
    testId: 'test.mail',
    params: { to: 'founder@aurora.example.test', locale: 'zh' },
  })
  assert.equal(zhRes.ok, true)
  assert.equal(sentPayload.subject, 'Aurora Labs · 测试邮件')
})

test('theme tokens, ConfirmDialog, dirty guard, and agent secret dialog honor locked UI contracts', () => {
  const tokens = readRepo('template/src/styles/tokens.css')
  assert.ok(tokens.includes('&@custom-variant dark') || tokens.includes('@custom-variant dark'))
  assert.ok(tokens.includes('&[data-theme="dark"]') || tokens.includes('[data-theme="dark"]'))
  assert.ok(tokens.includes(':root:not([data-theme])'))
  const variantBlock = tokens.slice(tokens.indexOf('@custom-variant dark'), tokens.indexOf('@custom-variant dark') + 360)
  assert.ok(!variantBlock.includes('.dark,'), 'dark variant must not depend on legacy .dark class')

  const confirmDialog = readRepo('template/src/components/patterns/ConfirmDialog.tsx')
  assert.ok(confirmDialog.includes('onConfirm: (payload: { reason: string }) => void | Promise<void>'))
  assert.ok(confirmDialog.includes('await Promise.resolve(onConfirm({ reason: reason.trim() }))'))
  assert.ok(confirmDialog.includes('catch {'))
  assert.ok(confirmDialog.includes('confirmPhrase'))

  const dirtyGuard = readRepo('template/src/admin/ui/dirty-guard.tsx')
  assert.ok(dirtyGuard.includes('shouldBlockFn:'))
  assert.ok(dirtyGuard.includes('withResolver: true'))
  assert.ok(dirtyGuard.includes('enableBeforeUnload:'))
  assert.ok(dirtyGuard.includes('proceedingRef'))

  const agentsTab = readRepo('template/src/admin/ui/agents/AgentsTab.tsx')
  assert.ok(agentsTab.includes('eventDetails.cancel()'))
  assert.ok(agentsTab.includes('disablePointerDismissal={!secretCopied}'))
  assert.ok(agentsTab.includes('onCopied={() => setSecretCopied(true)}'))
  assert.ok(agentsTab.includes('requireApprovalFor'))

  const redeem = readRepo('template/src/routes/admin/redeem.tsx')
  assert.ok(redeem.includes('await revokeRecordMut.mutateAsync({ id: revokeTarget.id, reason })'))

  const settings = readRepo('template/src/routes/admin/settings.tsx')
  assert.ok(settings.includes('OWNER_ECOSYSTEM_GUIDES'))
  assert.ok(settings.includes('https://waffo.ai'))
  assert.ok(settings.includes('/api/admin/settings/mail-preview'))
  assert.ok(settings.includes('data.corruptedKeys'))
  assert.ok(settings.includes('/api/commerce/webhooks/waffo'))
  assert.ok(settings.includes('<DirtyRouteGuard'))

  const posts = readRepo('template/src/routes/admin/posts.tsx')
  assert.ok(posts.includes('max-h-[90dvh]'))
  assert.ok(posts.includes("params.set('preview', '1')"))
  assert.ok(posts.includes('静态 Markdown 模式'))
})

test('marketing prose typography and hero non-breaking hyphens/caption track are wired', () => {
  const css = readRepo('modules/marketing/src/marketing/marketing.css')
  assert.ok(css.includes('.mkt-prose h3 {'))
  assert.ok(css.includes('.mkt-prose :not(pre) > code {'))
  assert.ok(css.includes('.mkt-prose blockquote {'))

  const hero = readRepo('modules/marketing/src/blocks/hero.tsx')
  assert.ok(hero.includes('srcLang="en"'))
  assert.ok(hero.includes('\\u2011'))
  assert.ok(hero.includes('nonBreakingHyphens(copy.title)'))

  const blog = readRepo('modules/marketing/src/routes/blog.$slug.tsx')
  assert.ok(blog.includes('IntersectionObserver'))
  assert.ok(blog.includes("activeTocId === item.id ? 'font-semibold text-primary-ink'"))
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearAuthLifecycleHooksForTest,
  registerAuthLifecycleHooks,
} from '../../src/kernel/auth-hooks.ts'
import {
  injectPublicSiteConfigIntoHtml,
  readHydratedPublicSiteConfig,
  resolvePublicSiteConfig,
  setServerPublicConfigReader,
} from '../../src/kernel/public-config.ts'
import { getWorkerPublicSiteConfig, runWithWorkerRequestContext } from '../../src/kernel/request-env.ts'
import { accountSessionCookieName, resolveAdminPrincipal } from '../../src/admin/auth.ts'
import * as accounts from '../../src/commerce/accounts.ts'
import { formatMessage, getMessages, languageNames, translations } from '../../src/i18n.ts'
import { candidateSessionCookieNames, resolveCookiePrefix, sessionCookieName } from '../../src/commerce/cookie-name.ts'
import { renderMailTemplate, resolveMailBrand, safeMailLogoUrl } from '../../src/commerce/mail/index.ts'
import { buildOidcAuthorizeUrl, generatePkcePair } from '../../src/commerce/oidc.ts'
import { commerce } from '../../src/commerce/worker.ts'
import { fixture, request, seedIdentity } from './fixture.ts'

test('white-label mail templates eliminate hardcoded branding, interpolate brandName, and filter SVG logos', async () => {
  assert.equal(safeMailLogoUrl('https://cdn.acme.test/logo.png'), 'https://cdn.acme.test/logo.png')
  assert.equal(safeMailLogoUrl('https://cdn.acme.test/logo.svg'), null)
  assert.equal(safeMailLogoUrl('https://cdn.acme.test/logo.SVG?v=2'), null)
  assert.equal(safeMailLogoUrl('http://cdn.acme.test/logo.png'), null)

  for (const kind of ['login', 'password_reset', 'email_verify', 'team_invite', 'ticket_reply'] as const) {
    for (const lang of Object.keys(languageNames)) {
      const rendered = renderMailTemplate(kind, lang, {
        actionUrl: 'https://acme.test/sign-in#login=tok123',
        brandName: 'Acme Studio',
        brandLogoUrl: 'https://cdn.acme.test/mark.png',
        supportEmail: 'help@acme.test',
      })
      assert.doesNotMatch(rendered.html, /A7s\.ai/i, `${kind}/${lang} must not hardcode A7s.ai`)
      assert.match(rendered.html, /Acme Studio/)
      assert.match(rendered.html, /https:\/\/cdn\.acme\.test\/mark\.png/)
      assert.match(rendered.html, /help@acme\.test/)
    }
  }

  // SVG logo gracefully falls back to clean text wordmark without <img>
  const svgFallback = renderMailTemplate('login', 'en', {
    actionUrl: 'https://acme.test/sign-in#login=tok123',
    brandName: 'Acme Studio',
    brandLogoUrl: 'https://cdn.acme.test/logo.svg',
  })
  assert.doesNotMatch(svgFallback.html, /<img\b/)
  assert.match(svgFallback.html, /Acme Studio/)

  const f = fixture()
  f.sqlite
    .prepare("INSERT OR REPLACE INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES ('BRAND_NAME', 'Nova Craft', 0, unixepoch(), 'owner')")
    .run()
  const resolved = await resolveMailBrand({}, f.db)
  assert.equal(resolved.brandName, 'Nova Craft')
})

test('cookie-name derives dev prefix from custom project name, honors COMMERCE_COOKIE_PREFIX, and preserves starter_account fallback', () => {
  const localUrl = new URL('http://localhost:3000')
  const prodUrl = new URL('https://app.acme.test')

  assert.equal(resolveCookiePrefix({}, prodUrl, 'acme-studio'), 'starter')
  assert.equal(resolveCookiePrefix({}, localUrl, 'acme-studio'), 'acme_studio')
  assert.equal(resolveCookiePrefix({}, localUrl, 'a7s-builder'), 'starter')
  assert.equal(resolveCookiePrefix({ COMMERCE_COOKIE_PREFIX: 'Custom-App!' }, prodUrl, 'acme-studio'), 'custom-app')
  assert.equal(sessionCookieName({ COMMERCE_COOKIE_PREFIX: 'acme' }, prodUrl), 'acme_account')
  assert.deepEqual(candidateSessionCookieNames({ COMMERCE_COOKIE_PREFIX: 'acme' }, prodUrl), ['acme_account', 'starter_account'])
})

test('OIDC helper generates S256 PKCE pairs and authorization URLs cleanly', async () => {
  const pkce = await generatePkcePair()
  assert.equal(pkce.method, 'S256')
  assert.ok(pkce.verifier.length >= 32)
  assert.ok(/^[A-Za-z0-9_-]+$/.test(pkce.challenge))
  const authUrl = new URL(
    buildOidcAuthorizeUrl({
      authorizationEndpoint: 'https://idp.example.test/authorize',
      clientId: 'client_123',
      redirectUri: 'https://app.example.test/callback',
      state: 'state_1',
      nonce: 'nonce_1',
      pkce,
    }),
  )
  assert.equal(authUrl.searchParams.get('code_challenge'), pkce.challenge)
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
})

test('DIP AuthLifecycleHooks fire for user creation, session issuance, email verification, and self-deletion', async () => {
  clearAuthLifecycleHooksForTest()
  const seen: string[] = []
  const unregister = registerAuthLifecycleHooks({
    id: 'test-auth-observer',
    onUserCreated(e) {
      seen.push(`created:${e.provider}:${e.userId}`)
    },
    onSessionIssued(e) {
      seen.push(`session:${e.userId}`)
    },
    onEmailVerified(e) {
      seen.push(`verified:${e.userId}`)
    },
    onAccountDeleted(e) {
      seen.push(`deleted:${e.userId}`)
    },
  })

  try {
    const f = fixture()
    const env = { ...f.env, COMMERCE_PASSWORD_AUTH: 'true' }
    const regRes = await commerce(
      request('auth/password/register', { email: 'hooks@example.test', password: 'StrongPassword99', language: 'en' }),
      env,
    )
    assert.equal(regRes.status, 201)
    assert.ok(seen.some(item => item.startsWith('created:password:')))
    assert.ok(seen.some(item => item.startsWith('session:')))

    const setCookie = regRes.headers.get('Set-Cookie') ?? ''
    const cookie = setCookie.split(';')[0]
    const acctRes = await commerce(request('account', undefined, cookie), env)
    const acct = await acctRes.json()
    const scope = `${acct.accountId}:${acct.scopeVersion}`

    const verifyMail = f.passwordless.at(-1)
    assert.ok(verifyMail)
    const verifyToken = new URL(verifyMail.text.split('\n\n')[1]).hash.slice('#verify-email='.length)
    const verifyRes = await commerce(request('auth/verify-email', { token: verifyToken }, cookie, scope), env)
    assert.equal(verifyRes.status, 200)
    assert.ok(seen.some(item => item.startsWith('verified:')))

    const delRes = await commerce(request('account/delete', { confirm: 'DELETE' }, cookie, scope), env)
    assert.equal(delRes.status, 200)
    assert.ok(seen.some(item => item.startsWith('deleted:')))
  } finally {
    unregister()
    clearAuthLifecycleHooksForTest()
  }
})

test('PublicSiteConfig resolves D1 overrides with safe embed filtering and XSS-safe SSR injection', async () => {
  const f = fixture()
  f.sqlite
    .prepare(
      `INSERT OR REPLACE INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by)
       VALUES
         ('BRAND_NAME', 'Solaris</script><script>alert(1)</script>', 0, unixepoch(), 'owner'),
         ('SUPPORT_CHAT_PROVIDER', 'crisp', 0, unixepoch(), 'owner'),
         ('CRISP_WEBSITE_ID', '12345678-1234-1234-1234-1234567890ab', 0, unixepoch(), 'owner'),
         ('COMMERCE_REDEEM_ENABLED', 'true', 0, unixepoch(), 'owner')`,
    )
    .run()

  const cfg = await resolvePublicSiteConfig({ COMMERCE_DB: f.db }, { fallbackTitle: 'Fallback' })
  assert.equal(cfg.supportChatProvider, 'crisp')
  assert.equal(cfg.crispWebsiteId, '12345678-1234-1234-1234-1234567890ab')
  assert.equal(cfg.redeemEnabled, true)

  const html = injectPublicSiteConfigIntoHtml('<!doctype html><html><head><title>T</title></head><body></body></html>', cfg)
  assert.doesNotMatch(html, /<\/script><script>alert/)
  assert.match(html, /__a7s_public_config__/)
})

test('i18n key-value modules preserve all 8 locales with 54 keys and type-safe interpolation', () => {
  const locales = Object.keys(languageNames) as Array<keyof typeof languageNames>
  assert.equal(locales.length, 8)
  const enKeys = Object.keys(translations.en).sort()
  assert.equal(enKeys.length, 54)
  for (const loc of locales) {
    assert.deepEqual(Object.keys(getMessages(loc)).sort(), enKeys, `Locale ${loc} key mismatch`)
  }
  assert.equal(formatMessage('Hello {name}, {count} left', { name: 'Ada', count: 3 }), 'Hello Ada, 3 left')
})

test('admin/auth aligns localhost derived cookie prefix with commerce/cookie-name and authenticates custom-named projects', async () => {
  const prevName = (globalThis as { __FREESTACK_STARTER_NAME__?: string }).__FREESTACK_STARTER_NAME__
  ;(globalThis as { __FREESTACK_STARTER_NAME__?: string }).__FREESTACK_STARTER_NAME__ = 'acme-craft'
  try {
    const localOrigin = 'http://localhost:3000'
    const localUrl = new URL(localOrigin)
    assert.equal(sessionCookieName({}, localUrl), 'acme_craft_account')
    assert.equal(accountSessionCookieName({}, localUrl), 'acme_craft_account')

    const f = fixture()
    f.sqlite.prepare('UPDATE starter_environment SET origin = ? WHERE slot = 1').run(localOrigin)
    const { context, cookie } = await seedIdentity(f.sqlite, 'local-rbac-admin')
    const rawSession = cookie.slice('starter_account='.length)
    const customCookie = `acme_craft_account=${rawSession}`

    f.sqlite
      .prepare("INSERT OR IGNORE INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at) SELECT ?, id, 'seed', unixepoch() FROM starter_admin_roles WHERE code = 'super_admin'")
      .run(context.userId)

    const localEnv = {
      ...f.env,
      COMMERCE_ORIGIN: localOrigin,
      DEMO_MODE: 'false',
      COMMERCE_LOCAL_PREVIEW: 'false',
    }
    const req = new Request(`${localOrigin}/admin`, { headers: { Cookie: customCookie } })
    const principal = await resolveAdminPrincipal(req, localEnv, accounts)
    assert.ok(principal, 'custom-named localhost session cookie must authenticate RBAC admin')
    assert.equal(principal.kind, 'human_rbac')
    assert.equal(principal.userId, context.userId)
  } finally {
    if (prevName === undefined) delete (globalThis as { __FREESTACK_STARTER_NAME__?: string }).__FREESTACK_STARTER_NAME__
    else (globalThis as { __FREESTACK_STARTER_NAME__?: string }).__FREESTACK_STARTER_NAME__ = prevName
  }
})

test('SSR PublicSiteConfig reads per-request AsyncLocalStorage config synchronously for zero hydration mismatch', async () => {
  setServerPublicConfigReader(getWorkerPublicSiteConfig)
  try {
    const f = fixture()
    f.sqlite
      .prepare("INSERT OR REPLACE INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES ('BRAND_NAME', 'A7s Craft Studio', 0, unixepoch(), 'owner')")
      .run()
    const cfg = await resolvePublicSiteConfig({ COMMERCE_DB: f.db }, { fallbackTitle: 'Launch Studio' })
    const ssrBrand = runWithWorkerRequestContext(
      new Request('https://starter.example.test/'),
      { COMMERCE_DB: f.db },
      () => readHydratedPublicSiteConfig().brandName,
      { publicSiteConfig: cfg },
    )
    assert.equal(ssrBrand, 'A7s Craft Studio')
  } finally {
    setServerPublicConfigReader(null)
  }
})

test('GET /api/commerce/status?session=1 reports signedIn boolean with HTTP 200 and zero 401 noise while preserving bare status schema', async () => {
  const f = fixture()
  const { cookie } = await seedIdentity(f.sqlite, 'status-session-user')

  const bare = await (await commerce(request('status'), f.env)).json()
  assert.equal('signedIn' in bare, false)

  const guestRes = await commerce(request('status?session=1'), f.env)
  assert.equal(guestRes.status, 200)
  assert.equal((await guestRes.json()).signedIn, false)

  const signedInRes = await commerce(request('status?session=1', undefined, cookie), f.env)
  assert.equal(signedInRes.status, 200)
  assert.equal((await signedInRes.json()).signedIn, true)
})

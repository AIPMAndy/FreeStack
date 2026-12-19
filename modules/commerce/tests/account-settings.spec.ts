import { expect, type Page } from '@playwright/test'
import { fixture, seedIdentity } from '../commerce/tests/fixture.ts'
import { createTeam, inviteMember } from '../src/commerce/accounts.ts'
import { token } from '../src/commerce/db.ts'
import { commerce } from '../src/commerce/worker.ts'
import { locales, messages } from '../src/commerce/messages.ts'
import { settingsCopy } from '../src/commerce/settings-copy.ts'
import { getAuthCopy } from '../src/commerce/auth/auth-copy.ts'
import { test } from './fixtures'
import site from '../site.config.json' with { type: 'json' }

test.skip('officialDemo' in site && site.officialDemo === true, 'Self-hosted accounts only.')

// Run real commerce handlers against isolated SQLite storage. Browser cookies travel through context.
async function connect(page: Page, base: string) {
  const f = fixture()
  f.env.COMMERCE_ORIGIN = base
  f.env.COMMERCE_AGENT = 'false'
  f.sqlite.prepare('UPDATE starter_environment SET origin = ?').run(base)
  await page.route('https://a7s.ai/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }))
  await page.context().route('**/api/commerce/**', async route => {
    const browser = route.request()
    const response = await commerce(new Request(browser.url(), {
      method: browser.method(), headers: await browser.allHeaders(), body: browser.postData(),
    }), f.env)
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
  })
  return f
}

const nameField = (page: Page) => page.locator('#profile-name')
const emailFormInput = (page: Page) => page.locator('main form input[type="email"]:visible').first()
const langSelect = (page: Page) => page.locator('header select').filter({ has: page.locator('option[value="zh"]') }).first()
const workspaceSelect = (page: Page) => page.getByLabel(getAuthCopy('en').workspaceSwitchLabel)

async function signIn(page: Page, f: ReturnType<typeof fixture>, address = 'preview@example.test') {
  await page.locator('main form input[type="email"]:visible').first().waitFor({ state: 'visible', timeout: 20_000 })
  if (!(await page.locator('#signin-email-magic:visible, #signin-email-only-magic:visible').count())) {
    await page.getByText(getAuthCopy('en').tabMagicLink, { exact: true }).click()
    await expect(page.locator('#signin-email-magic')).toBeVisible()
  }
  await emailFormInput(page).fill(address)
  await page.locator('main form button[type="submit"]:visible').first().click()
  await expect(page.getByRole('status')).toHaveText(messages.en.sent)
  const link = new URL(f.passwordless.at(-1)!.text.split('\n\n')[1])
  await page.goto(link.href)
  const open = page.getByRole('button', { name: messages.en.open })
  await expect(open).toBeVisible()
  await open.press('Enter')
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 20_000 }).not.toBe('/sign-in')
  await expect.poll(() => new URL(page.url()).hash === '').toBe(true)
}

test('standalone sign-in, profile settings, receipts, 8 languages, and user switching', async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  const f = await connect(page, baseURL!)
  await page.setViewportSize({ width: 1440, height: 940 })
  const initial = await page.goto('/account?lang=en')
  await expect(page).toHaveURL(/\/sign-in/)
  expect(initial?.headers()['x-content-type-options']).toBe('nosniff')
  expect(initial?.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin')
  await expect(page.locator('main input[type="email"]')).toBeVisible()
  await expect(page.getByText(settingsCopy.en.google, { exact: true })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('login-en.png') })

  await signIn(page, f)
  await expect(page).toHaveURL(/\/account/)
  await page.goto('/account/billing?lang=en')
  await expect(page.locator('main')).toContainText(messages.en.emptyOrders)

  await page.goto('/account/profile?lang=en')
  await expect(nameField(page)).toBeVisible()
  await nameField(page).fill('Studio')
  await page.locator('form input[type=checkbox]').check()
  await page.getByRole('button', { name: settingsCopy.en.save }).click()
  await expect(page.locator('form [role=status]')).toContainText(settingsCopy.en.saved)
  await page.screenshot({ path: info.outputPath('profile-en.png') })

  f.sqlite.exec("CREATE TRIGGER deny_change BEFORE UPDATE ON starter_preferences BEGIN SELECT RAISE(ABORT, 'offline'); END;")
  await nameField(page).fill('Unsaved')
  await page.getByRole('button', { name: settingsCopy.en.save }).click()
  await expect(page.locator('form [role=alert]')).toBeVisible()
  await expect(nameField(page)).toHaveValue('Studio')
  f.sqlite.exec('DROP TRIGGER deny_change')

  f.sqlite.exec(`INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units,
    minor_amount, currency, status, created, subscription_status)
    SELECT 'sample-order', id, personal_user, 'internal', 'stripe', 'test', 'pro-monthly', 'internal', 'subscription',
      100, 1000, 'USD', 'paid', unixepoch(), 'paused' FROM starter_accounts WHERE kind = 'personal';
    INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref, minor_amount, currency, units)
      VALUES ('sample-charge', 'sample-order', 'stripe', 'test', 'internal', 'internal', 750, 'USD', 100);
    INSERT INTO starter_credit_batches(id, account_id, units, starts)
      SELECT 'sample-charge', account_id, 100, unixepoch() FROM starter_orders WHERE id = 'sample-order'`)
  await page.goto('/account/billing?lang=en')
  const summary = page.locator('details summary').first()
  await expect(summary).toBeVisible()
  await summary.click()
  await expect(page.locator('details[open]')).toContainText('$7.50')

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 940 })
    await page.goto('/account/profile?lang=en')
    for (const lang of locales) {
      await langSelect(page).selectOption(lang)
      await expect(page.locator('html')).toHaveAttribute('lang', lang)
      await expect(page.locator('main h1')).toHaveText(settingsCopy[lang].profile)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  }
  await page.goto('/account/billing?lang=zh')
  await expect(page.locator('main')).toContainText(settingsCopy.zh.receipts)
  await page.screenshot({ path: info.outputPath('settings-zh-390.png'), fullPage: true })

  // Switch user from Security route sign-out, then verify each user sees only their own profile.
  await page.goto('/account/security?lang=en')
  await page.getByRole('button', { name: settingsCopy.en.switchUser }).click()
  await expect(page).toHaveURL(/\/sign-in/)
  await signIn(page, f, 'another@example.test')
  await page.goto('/account/profile?lang=en')
  await expect(nameField(page)).toHaveValue('')

  await page.goto('/account/security?lang=en')
  await page.getByRole('button', { name: settingsCopy.en.switchUser }).click()
  await expect(page).toHaveURL(/\/sign-in/)
  await signIn(page, f, 'preview@example.test')
  await page.goto('/account/profile?lang=en')
  await expect(nameField(page)).toHaveValue('Studio')
})

test('team invite, cross-tab workspace sync, leave, and cross-tab logout isolate state', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const f = await connect(page, baseURL!)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/sign-in?lang=en')
  await signIn(page, f, 'member-team@example.test')

  const owner = await seedIdentity(f.sqlite, 'team-owner-e2e')
  const teamId = await createTeam(f.db, owner.context, token())
  f.sqlite.prepare('UPDATE starter_sessions SET account_id = ? WHERE token_hash = ?').run(teamId, owner.context.credential)
  const teamContext = { ...owner.context, accountId: teamId, kind: 'team' as const }
  const invite = await inviteMember(f.db, f.env, teamContext, 'member-team@example.test')

  const second = await page.context().newPage()
  await second.goto('/account/profile?lang=en')

  await page.goto('/account/team?lang=en')
  const acceptInput = page.locator(`input[placeholder="${getAuthCopy('en').inviteCodePlaceholder}"]`)
  await acceptInput.fill(invite)
  await acceptInput.press('Enter')
  await expect(workspaceSelect(page).locator('option')).toHaveCount(2)

  // Switch to team on first tab -> other tab drops local draft and adopts team workspace.
  await second.goto('/account/profile?lang=en')
  await second.locator('#profile-name').waitFor()
  await second.locator('#profile-name').fill('Discard me')
  await workspaceSelect(page).selectOption(teamId)
  await expect(workspaceSelect(second)).toHaveValue(teamId, { timeout: 20_000 })
  await expect(second.locator('#profile-name')).not.toHaveValue('Discard me')

  // Member leaves team from team page -> back to personal workspace.
  await page.goto('/account/team?lang=en')
  await expect(page.getByRole('button', { name: messages.en.leave })).toBeVisible()
  await page.getByRole('button', { name: messages.en.leave }).click()
  const confirmLeave = page.getByRole('dialog').getByRole('button', { name: 'Confirm' })
  await expect(confirmLeave).toBeVisible()
  await confirmLeave.click()
  await expect(page.getByRole('button', { name: messages.en.leave })).toHaveCount(0)
  await expect.poll(async () => (await page.evaluate(() => fetch('/api/commerce/account').then(r => r.json()))).accounts.length).toBe(1)

  // Cross-tab logout: signing out in second tab clears first tab workspace and routes to /sign-in.
  await page.goto('/account/profile?lang=en')
  await second.bringToFront()
  await second.goto('/account/profile?lang=en')
  await second.locator('button:has(svg.lucide-log-out)').first().click()
  await expect(second).toHaveURL(/\/sign-in/)
  await expect(page).toHaveURL(/\/sign-in/, { timeout: 20_000 })
  await expect(nameField(page)).toHaveCount(0)
  await second.close()
})

test('legacy hash redirects, returnTo destinations, and invalid links are recoverable', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  const f = await connect(page, baseURL!)
  await page.goto('/sign-in?lang=en&returnTo=' + encodeURIComponent('/'))
  await signIn(page, f)
  await expect(page).toHaveURL(baseURL + '/?lang=en')

  // Legacy /account#orders hash maps to /account/billing.
  await page.goto('/account?lang=en#orders')
  await expect.poll(() => new URL(page.url()).pathname).toBe('/account/billing')

  // Legacy /account#login=... hash redirects to /sign-in and completes magic-link confirmation there.
  await page.locator('button:has(svg.lucide-log-out)').first().click()
  await expect(page).toHaveURL(/\/sign-in/)
  await commerce(new Request(baseURL + '/api/commerce/login', {
    method: 'POST',
    headers: { Origin: baseURL!, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'hash-login@example.test', language: 'en' }),
  }), f.env)
  const link = new URL(f.passwordless.at(-1)!.text.split('\n\n')[1])
  await page.goto('/account?lang=en#login=' + encodeURIComponent(link.hash.slice(7)))
  await expect.poll(() => new URL(page.url()).pathname).toBe('/sign-in')
  const open = page.getByRole('button', { name: messages.en.open })
  await expect(open).toBeVisible()
  await open.click()
  await expect.poll(() => new URL(page.url()).pathname).not.toBe('/sign-in')
  await expect(page.getByRole('heading', { name: getAuthCopy('en').navOverview })).toBeVisible()

  // Invalid token lands back on editable form with alert, never stuck on broken screen.
  await page.locator('button:has(svg.lucide-log-out)').first().click()
  await expect(page).toHaveURL(/\/sign-in/)
  await page.goto('/sign-in?lang=en#login=' + '0'.repeat(64))
  await page.getByRole('button', { name: messages.en.open }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(emailFormInput(page)).toBeVisible()
})

test('revoking another login session removes that session while current session stays signed in', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  const f = await connect(page, baseURL!)
  await page.goto('/sign-in?lang=en')
  await signIn(page, f, 'revoke-owner@example.test')

  const post = (path: string, form: object) => commerce(new Request(baseURL + '/api/commerce/' + path, {
    method: 'POST', headers: { origin: baseURL!, 'Content-Type': 'application/json' }, body: JSON.stringify(form),
  }), f.env)
  await post('login', { email: 'revoke-owner@example.test', language: 'en' })
  const link = new URL(f.passwordless.at(-1)!.text.split('\n\n')[1])
  const other = await post('redeem', { token: link.hash.slice(7) })
  const otherCookie = other.headers.get('set-cookie')!.split(';')[0]
  const checkOther = () => commerce(new Request(baseURL + '/api/commerce/account', {
    headers: { Cookie: otherCookie },
  }), f.env)
  expect((await checkOther()).status).toBe(200)

  await page.goto('/account/security?lang=en')
  await page.reload()
  const revokeButtons = page.getByRole('button', { name: settingsCopy.en.revoke })
  await expect(revokeButtons).toHaveCount(1)
  await revokeButtons.click()
  await expect(page.getByRole('button', { name: settingsCopy.en.revoke })).toHaveCount(0)
  expect((await checkOther()).status).toBe(401)
})

test('account sign-in handles missing mail and missing database setup honestly', async ({ page, baseURL }) => {
  const f = await connect(page, baseURL!)
  await page.setViewportSize({ width: 390, height: 844 })
  const db = f.env.COMMERCE_DB
  f.env.COMMERCE_DB = undefined
  await page.goto('/sign-in?lang=zh')
  await expect(page.getByText(messages.zh.setupLocal)).toBeVisible()
  await expect(page.locator('input[type=email]')).toHaveCount(0)
  f.env.COMMERCE_DB = db

  f.env.COMMERCE_EMAIL = undefined
  await page.goto('/sign-in?lang=zh')
  await expect(page.locator('input[type=email]')).toHaveCount(0)
  expect(f.passwordless.length).toBe(0)
  await page.locator('header a').first().click()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/')
})

test('Turnstile single-use tokens refresh across standalone sign-in, forgot-password, and sign-up routes', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const f = fixture()
  const host = 'starter.example.test'
  const env = {
    ...f.env,
    COMMERCE_ORIGIN: baseURL!,
    COMMERCE_AGENT: 'false',
    COMMERCE_PASSWORD_AUTH: 'true',
    TURNSTILE_SITE_KEY: '0x4AAAAAA_e2e_site',
    TURNSTILE_SECRET_KEY: '0x4AAAAAA_e2e_secret',
    TURNSTILE_HOSTNAMES: host,
  }
  f.sqlite.prepare('UPDATE starter_environment SET origin = ?').run(baseURL!)

  const consumed = new Set<string>()
  const verifiedTokens: Array<{ token: string; action: string }> = []
  const origFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { response: string }
      const match = /^ts-(login|signup|forgot)-\d+$/.exec(payload.response ?? '')
      if (!match || consumed.has(payload.response)) {
        return Response.json({ success: false, action: '', hostname: host })
      }
      consumed.add(payload.response)
      verifiedTokens.push({ token: payload.response, action: match[1]! })
      return Response.json({ success: true, action: match[1]!, hostname: host })
    }
    return origFetch(input, init)
  }) as typeof fetch

  try {
    const seeded = await commerce(new Request(baseURL + '/api/commerce/auth/password/register', {
      method: 'POST',
      headers: { Origin: baseURL!, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'retry@example.test',
        password: 'ValidPassword123!',
        language: 'en',
        turnstileToken: 'ts-signup-0',
      }),
    }), env)
    expect(seeded.status).toBe(201)

    await page.addInitScript(() => {
      let seq = 0
      const widgets = new Map<string, { action: string; callback: (token: string) => void }>()
      ;(window as unknown as { __tsEvents: string[] }).__tsEvents = []
      ;(window as unknown as { turnstile: unknown }).turnstile = {
        render(_el: HTMLElement, opts: { action: string; callback: (token: string) => void }) {
          const id = 'w-' + (++seq)
          widgets.set(id, { action: opts.action, callback: opts.callback })
          const tok = `ts-${opts.action}-${seq}`
          ;(window as unknown as { __tsEvents: string[] }).__tsEvents.push(`render:${opts.action}:${tok}`)
          queueMicrotask(() => opts.callback(tok))
          return id
        },
        reset(id?: string) {
          const entry = id ? widgets.get(id) : undefined
          if (!entry) return
          const tok = `ts-${entry.action}-${++seq}`
          ;(window as unknown as { __tsEvents: string[] }).__tsEvents.push(`reset:${entry.action}:${tok}`)
          queueMicrotask(() => entry.callback(tok))
        },
        remove(id?: string) {
          if (id) widgets.delete(id)
        },
      }
    })

    await page.route('https://a7s.ai/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }))
  await page.context().route('**/api/commerce/**', async route => {
      const browser = route.request()
      const response = await commerce(new Request(browser.url(), {
        method: browser.method(),
        headers: await browser.allHeaders(),
        body: browser.postData(),
      }), env)
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      })
    })

    await page.goto('/sign-in?lang=en')
    // Password tab default: one login Turnstile widget.
    await expect(page.locator('.cf-turnstile[data-action="login"]')).toHaveCount(1)
    await expect(page.locator('#signin-email-pwd')).toBeVisible()

    await page.locator('#signin-email-pwd').fill('retry@example.test')
    await page.locator('#signin-password').fill('WrongPassword999!')
    await page.getByRole('button', { name: settingsCopy.en.passwordSignIn }).click()
    await expect(page.getByRole('alert')).toBeVisible()

    await page.locator('#signin-password').fill('ValidPassword123!')
    await page.getByRole('button', { name: settingsCopy.en.passwordSignIn }).click()
    await expect(page).toHaveURL(/\/account/)
    await expect(page.locator('main h1')).toBeVisible()

    const loginTokens = verifiedTokens.filter(v => v.action === 'login').map(v => v.token)
    expect(loginTokens.length).toBe(2)
    expect(loginTokens[0]).not.toBe(loginTokens[1])

    // Forgot password is its own route with action=forgot Turnstile widget and anti-enumeration receipt.
    await page.locator('button:has(svg.lucide-log-out)').first().click()
    await expect(page).toHaveURL(/\/sign-in/)
    await page.getByRole('link', { name: settingsCopy.en.forgotPassword }).click()
    await expect(page).toHaveURL(/\/forgot-password/)
    await expect(page.locator('.cf-turnstile[data-action="forgot"]')).toHaveCount(1)
    await expect(page.locator('.cf-turnstile[data-action="login"]')).toHaveCount(0)
    await page.locator('#forgot-email').fill('retry@example.test')
    const forgotSubmit = page.locator('main form button[type="submit"]')
    await forgotSubmit.click()
    await expect(page.getByRole('status')).toBeVisible()

    // Sign-up is its own route with action=signup Turnstile and redirects to verify-email when mail is configured.
    await page.goto('/sign-up?lang=en')
    await expect(page.locator('.cf-turnstile[data-action="signup"]')).toHaveCount(1)
    await expect(page.locator('.cf-turnstile[data-action="login"]')).toHaveCount(0)
    await page.locator('#signup-email').fill('fresh-signup@example.test')
    await page.locator('#signup-password').fill('StrongSignUp123!')
    await page.locator('#signup-confirm').fill('StrongSignUp123!')
    await page.locator('main form button[type="submit"]').click()
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 20_000 }).toMatch(/\/(verify-email|account)/)
    expect(verifiedTokens.some(v => v.action === 'forgot')).toBe(true)
    expect(verifiedTokens.some(v => v.action === 'signup')).toBe(true)
  } finally {
    globalThis.fetch = origFetch
  }
})

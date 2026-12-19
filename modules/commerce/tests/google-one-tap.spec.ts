import { expect, type Page } from '@playwright/test'
import { locales, messages } from '../src/commerce/messages.ts'
import { settingsCopy } from '../src/commerce/settings-copy.ts'
import { getAuthCopy } from '../src/commerce/auth/auth-copy.ts'
import { test } from './fixtures'
import site from '../site.config.json' with { type: 'json' }

test.skip('officialDemo' in site && site.officialDemo === true, 'Self-hosted accounts only.')

const gis = `
  const panel = document.createElement('div')
  const button = (target, label, action) => {
    const node = document.createElement('button')
    node.textContent = label
    node.onclick = action
    target.append(node)
  }
  const accept = () => options.callback({ credential: 'signed-credential' })
  let options
  window.google = { accounts: { id: {
    initialize(config) {
      const log = document.documentElement.dataset
      log.initializations = String(Number(sessionStorage.getItem('gis-initializations') || '0') + 1)
      sessionStorage.setItem('gis-initializations', log.initializations)
      options = config
    },
    prompt() {
      const log = document.documentElement.dataset
      log.prompts = String(Number(sessionStorage.getItem('gis-prompts') || '0') + 1)
      log.config = [options.client_id, options.nonce, !!options.auto_select].join(',')
      sessionStorage.setItem('gis-prompts', log.prompts)
      sessionStorage.setItem('gis-config', log.config)
      button(panel, 'Accept One Tap', () => { accept(); accept() })
      button(panel, 'Dismiss One Tap', () => panel.remove())
      document.body.prepend(panel)
    },
    cancel() { panel.remove() },
    renderButton(node) { button(node, 'Google sign-in', accept) },
  } } }
`

async function openLogin(page: Page, mode: 'enabled' | 'disabled' | 'blocked' | 'authenticated' | 'reject-once' | 'oauth' | 'turnstile', returnTo = '/account/billing') {
  await page.setViewportSize({ width: 1280, height: 860 })
  const calls = { scripts: 0, starts: 0, credentials: [] as unknown[] }
  const turnstileSiteKey = mode === 'turnstile' ? '0x4AAAAAA_test_key' : undefined
  const googleOneTapClientId = mode === 'disabled' ? undefined : 'client.apps.googleusercontent.com'
  const space = { id: 'personal', kind: 'personal', role: 'owner' }
  let signedIn = mode === 'authenticated'
  await page.route('https://a7s.ai/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }))
  await page.route('https://accounts.google.com/gsi/client*', route => {
    calls.scripts++
    return mode === 'blocked' ? route.abort() : route.fulfill({ contentType: 'application/javascript', body: gis })
  })
  await page.route('**/api/commerce/**', route => {
    const request = route.request()
    const reply = (json: object, status = 200) => route.fulfill({ json, status })
    switch (new URL(request.url()).pathname.slice('/api/commerce/'.length)) {
      case 'status': {
        const includeSession = new URL(request.url()).searchParams.get('session') === '1'
        return reply({
          status: 'ready', canEmail: true, canGoogle: mode === 'oauth', googleOneTapClientId, turnstileSiteKey,
          ...(includeSession ? { signedIn } : {}),
        })
      }
      case 'account': return signedIn
        ? reply({
            accountId: space.id, kind: space.kind, role: space.role, scopeVersion: 1, session: 'sess-google',
            accounts: [space], teams: false, agent: false,
            settings: { profile: { name: '', lowBalance: false, revision: 0 }, method: 'email', emailVerified: true, sessions: [] },
          })
        : reply({ error: 'sign_in_required' }, 401)
      case 'entitlements': return reply({ units: 0, features: [], subscriptions: [] })
      case 'billing': return reply({ products: [], orders: [] })
      case 'tickets': return reply({ items: [] })
      case 'google/one-tap/start':
        calls.starts++
        expect(request.postDataJSON()).toEqual({})
        return reply({ nonce: calls.starts === 1 ? 'server-nonce' : 'retry-nonce' })
      case 'google/one-tap':
        calls.credentials.push(request.postDataJSON())
        if (mode === 'reject-once' && calls.credentials.length === 1) return reply({ error: 'invalid' }, 401)
        signedIn = true
        return reply({ signedIn })
      case 'login': return reply({ accepted: true }, 202)
      default: return route.abort()
    }
  })
  await page.goto('/sign-in?lang=en&returnTo=' + encodeURIComponent(returnTo))
  return calls
}

const retry = (page: Page) => page.getByRole('button', { name: settingsCopy.en.google + ' · ' + settingsCopy.en.again })
const signedInShellReady = async (page: Page) => {
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 20_000 }).toBe('/account/billing')
  await expect(page.locator('main h1')).toHaveText(getAuthCopy('en').navBilling)
}

test('successful One Tap never offers a retry while home navigation is delayed', async ({ page }) => {
  const calls = await openLogin(page, 'enabled', '/')
  await page.evaluate(label => {
    new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes].some(node => node.textContent === label))) {
        sessionStorage.setItem('retry-shown', 'yes')
      }
    }).observe(document.body, { childList: true, subtree: true })
  }, settingsCopy.en.google + ' · ' + settingsCopy.en.again)
  await page.route(url => url.pathname === '/', async route => {
    await new Promise(resolve => setTimeout(resolve, 250))
    await route.fulfill({ contentType: 'text/html', body: '<h1>Home</h1>' })
  })
  await page.getByRole('button', { name: 'Accept One Tap' }).click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('retry-shown'))).toBeNull()
  expect(calls.credentials).toHaveLength(1)
})

test('a failed exchange retries with a new nonce and returns to legacy orders hash target', async ({ page }) => {
  const calls = await openLogin(page, 'reject-once', '/account#orders')
  await page.getByRole('button', { name: 'Accept One Tap' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(retry(page)).toBeVisible()
  await retry(page).click()
  await page.getByRole('button', { name: 'Google sign-in' }).click()
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 20_000 }).toBe('/account/billing')
  expect(await page.evaluate(() => sessionStorage.getItem('gis-prompts'))).toBe('1')
  expect(calls.starts).toBe(2)
  expect(calls.credentials).toEqual(['server-nonce', 'retry-nonce'].map(nonce => ({ credential: 'signed-credential', nonce })))
})

test('a blocked Google script can load on retry', async ({ page }) => {
  const calls = await openLogin(page, 'blocked')
  await expect(retry(page)).toBeVisible()
  expect(calls.starts).toBe(0)
  await page.route('https://accounts.google.com/gsi/client*', route => route.fulfill({ contentType: 'application/javascript', body: gis }))
  await retry(page).click()
  await page.getByRole('button', { name: 'Google sign-in' }).click()
  await signedInShellReady(page)
  expect(calls.starts).toBe(1)
})

for (const mode of ['enabled', 'oauth'] as const) {
  test('only redirect OAuth offers linking in every language (' + mode + ')', async ({ page }) => {
    const calls = await openLogin(page, mode)
    await page.getByRole('button', { name: 'Dismiss One Tap' }).click()
    await expect(page.getByRole('button', { name: 'Google sign-in' })).toHaveCount(mode === 'oauth' ? 0 : 1)
    for (const language of locales) {
      const words = settingsCopy[language]
      await page.locator('header select').selectOption(language)
      const footnote = page.locator('main p').filter({ hasText: words.separate }).first()
      await expect(footnote).toHaveText(
        mode === 'oauth' ? words.separate + ' ' + words.linkHint : words.separate,
      )
      if (mode === 'oauth') await expect(page.getByRole('button', { name: words.google })).toBeVisible()
    }
    expect(calls.starts).toBe(1)
  })
}

test('One Tap prompts once and returns the signed-in user to their billing page', async ({ page }) => {
  const calls = await openLogin(page, 'enabled')
  await expect(page.getByRole('button', { name: 'Google sign-in' })).toBeVisible()
  await page.getByRole('button', { name: 'Accept One Tap' }).click()
  await signedInShellReady(page)
  await expect(page.getByRole('button', { name: 'Accept One Tap' })).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('gis-config'))).toBe('client.apps.googleusercontent.com,server-nonce,false')
  expect(await page.evaluate(() => sessionStorage.getItem('gis-prompts'))).toBe('1')
  expect(calls).toEqual({ scripts: 1, starts: 1, credentials: [{ credential: 'signed-credential', nonce: 'server-nonce' }] })
})

test('One Tap and Turnstile stay closed on the email receipt and recover on edit', async ({ page }) => {
  await page.addInitScript(() => {
    let renders = 0
    ;(window as unknown as { turnstile: unknown }).turnstile = {
      render(_element: HTMLElement, options: { action: string; callback: (token: string) => void }) {
        const id = options.action + '-' + ++renders
        document.documentElement.dataset.challenge = id
        queueMicrotask(() => options.callback(id))
        return id
      },
      reset() { document.documentElement.dataset.reset = 'yes' },
      remove(id: string) { document.documentElement.dataset.removed = id },
    }
  })
  const calls = await openLogin(page, 'turnstile')
  const html = page.locator('html')
  const email = page.locator('main form input[type="email"]')
  const send = page.getByRole('button', { name: messages.en.send })
  const google = page.getByRole('button', { name: 'Google sign-in' })
  const prompt = page.getByRole('button', { name: 'Accept One Tap' })
  await expect(prompt).toBeVisible()
  await expect(google).toBeVisible()
  await email.fill('person@example.test')
  await expect(send).toBeEnabled()
  const challenge = await html.getAttribute('data-challenge') ?? ''
  expect(challenge).toMatch(/^login-\d+$/)
  const request = page.waitForRequest('**/api/commerce/login')
  await send.click()
  expect((await request).postDataJSON()).toMatchObject({ email: 'person@example.test', turnstileToken: challenge })
  const receipt = page.getByRole('status')
  await expect(receipt).toHaveText(messages.en.sent)
  await expect(html).toHaveAttribute('data-removed', challenge)

  const checked = page.waitForResponse('**/api/commerce/status*')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(await (await checked).json()).toMatchObject({ signedIn: false })
  await expect(receipt).toHaveText(messages.en.sent)
  await expect(page.locator('.cf-turnstile')).toHaveCount(0)
  await expect(html).toHaveAttribute('data-challenge', challenge)
  await expect(html).not.toHaveAttribute('data-reset', 'yes')
  await expect(prompt).toHaveCount(0)
  await expect(google).toHaveCount(0)
  await expect(email).toHaveCount(0)
  expect(calls.starts).toBe(1)

  await page.getByRole('button', { name: messages.en.editEmail }).click()
  await expect(email).toHaveValue('person@example.test')
  await email.fill('edited@example.test')
  await expect(send).toBeEnabled()
  await expect(page.locator('.cf-turnstile[data-action="login"]')).toHaveCount(1)
  await expect(html).not.toHaveAttribute('data-challenge', challenge)
  await expect(google).toBeVisible()
  await expect(html).toHaveAttribute('data-prompts', '1')
  await expect(prompt).toHaveCount(0)
  await google.click()
  await signedInShellReady(page)
  expect(calls).toEqual({ scripts: 1, starts: 2, credentials: [{ credential: 'signed-credential', nonce: 'retry-nonce' }] })
})

test('returning to a signed-out tab keeps the original button, nonce and callback', async ({ page }) => {
  const calls = await openLogin(page, 'enabled')
  await page.getByRole('button', { name: 'Dismiss One Tap' }).click()
  const check = page.waitForResponse('**/api/commerce/status*')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await check
  await page.getByRole('button', { name: 'Google sign-in' }).click()
  await signedInShellReady(page)
  expect(await page.evaluate(() => sessionStorage.getItem('gis-initializations'))).toBe('1')
  expect(calls.starts).toBe(1)
})

for (const mode of ['disabled', 'authenticated'] as const) {
  test('One Tap never loads when ' + mode, async ({ page }) => {
    const calls = await openLogin(page, mode)
    if (mode === 'disabled') {
      await expect(page.getByRole('button', { name: messages.en.send })).toBeVisible()
      await expect(page.locator('script[src*="accounts.google.com"]')).toHaveCount(0)
    } else {
      await expect.poll(() => new URL(page.url()).pathname, { timeout: 20_000 }).toBe('/account/billing')
    }
    expect(calls).toEqual({ scripts: 0, starts: 0, credentials: [] })
  })
}

for (const mode of ['enabled', 'blocked'] as const) {
  test('email sign-in still works when One Tap is ' + (mode === 'enabled' ? 'dismissed' : mode), async ({ page }) => {
    const calls = await openLogin(page, mode)
    if (mode === 'enabled') await page.getByRole('button', { name: 'Dismiss One Tap' }).click()
    else await expect.poll(() => calls.scripts).toBe(1)
    await page.locator('main form input[type="email"]').fill('person@example.test')
    await page.getByRole('button', { name: messages.en.send }).click()
    await expect(page.getByRole('status')).toHaveText(messages.en.sent)
    expect(calls.credentials).toEqual([])
  })
}

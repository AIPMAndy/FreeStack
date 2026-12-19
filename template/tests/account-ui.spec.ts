import { existsSync } from 'node:fs'
import { expect, type Page } from '@playwright/test'
import { test } from './fixtures'
import { languageNames } from '../src/i18n'
import site from '../site.config.json' with { type: 'json' }

test.skip(('officialDemo' in site && site.officialDemo === true) || !existsSync('src/routes/account.tsx'), 'Requires a self-hosted account module.')

// Literal labels keep this base-shipped spec type-safe in projects without Commerce installed.
const COPY = {
  en: { retry: 'Refresh', navOverview: 'Overview', workspaceSwitchLabel: 'Active workspace', backToWorkspace: 'Workspace' },
  zh: {
    retry: '刷新',
    navBilling: '套餐与订单',
    ownerOnlyBilling: '仅团队所有者可管理该工作空间的账单、订单与购买操作。',
    workspaceSwitchLabel: '当前工作空间',
    backToWorkspace: '返回工作台',
  },
}

const balanceTitle = (page: Page) => page.locator('[data-slot="sidebar-inset"] main .text-3xl').first()
const langSelect = (page: Page) => page.locator('header select').filter({ has: page.locator('option[value="zh"]') }).first()
const workspaceSelect = (page: Page, lang: 'en' | 'zh') => page.getByLabel(COPY[lang].workspaceSwitchLabel)

test('standalone account shell isolates scoped balances, retries failed reads, and hides member billing', async ({ page }, info) => {
  const spaces = [
    { id: 'personal', kind: 'personal', role: 'owner' },
    { id: 'team', kind: 'team', role: 'member' },
  ]
  let index = 0
  let unavailable = true
  const writes: string[] = []
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('https://a7s.ai/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }))
  await page.route('**/api/config', route => route.fulfill({
    json: { signedIn: true, access: 'local', protected: false, analytics: null, mode: 'demo' },
  }))
  await page.route('**/api/commerce/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const action = url.pathname.split('/').pop()!
    const space = spaces[index]
    if (request.method() === 'POST') writes.push(action)
    if (action === 'status') return route.fulfill({ json: { status: 'ready', canEmail: true } })
    if (action === 'account') return route.fulfill({ json: {
      accountId: space.id,
      kind: space.kind,
      role: space.role,
      accounts: spaces,
      scopeVersion: index,
      session: 'sess-' + space.id,
      teams: true,
      agent: false,
      settings: {
        profile: { name: 'Owner', lowBalance: false, revision: 0 },
        method: 'email',
        emailVerified: true,
        sessions: [],
      },
    } })
    expect(request.headers()['x-account-scope']).toBe(space.id + ':' + index)
    if (action === 'switch') {
      expect(request.postDataJSON()).toEqual({ accountId: 'team' })
      index = 1
      return route.fulfill({ json: { ok: true } })
    }
    if (action === 'entitlements') return route.fulfill({ json: { units: index ? 17 : 42, features: [], subscriptions: [] } })
    if (action === 'tickets') return route.fulfill({ json: { items: [] } })
    if (action === 'billing') {
      if (unavailable) {
        unavailable = false
        return route.abort()
      }
      return route.fulfill({ json: { products: [], orders: [] } })
    }
    return route.fulfill({ json: { items: [] } })
  })

  const response = await page.goto('/account?lang=en')
  expect(response?.headers()['x-content-type-options']).toBe('nosniff')
  expect(response?.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin')
  expect(response?.headers()['x-frame-options']).toBeDefined()

  // Initial billing read fails -> layout renders an alert with a manual retry button.
  const retryButton = page.getByRole('button', { name: COPY.en.retry }).first()
  await expect(retryButton).toBeVisible()
  await retryButton.click()
  await expect(balanceTitle(page)).toHaveText('42')
  await expect(page.locator('h1')).toHaveText(COPY.en.navOverview)

  // Self-hosted OFL fonts load from this origin only (no Google Fonts or external font CDN calls).
  await page.evaluate(() => document.fonts.ready)
  const fontUrls = await page.evaluate(() =>
    performance.getEntriesByType('resource').map(entry => entry.name).filter(name => /\.woff2(\?|$)/.test(name)),
  )
  expect(fontUrls.some(url => url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com'))).toBe(false)

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    for (const locale of Object.keys(languageNames)) {
      await langSelect(page).selectOption(locale)
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await langSelect(page).selectOption('zh')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  await page.screenshot({ path: info.outputPath('account-zh-390.png'), fullPage: true })

  // Switching workspace cancels and clears previous private state and renders team balance 17.
  await workspaceSelect(page, 'zh').selectOption('team')
  await expect(balanceTitle(page)).toHaveText('17')
  await expect(balanceTitle(page)).not.toHaveText('42')

  // Member role is redirected to owner-only billing notice on the billing subpage.
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.locator('aside button, [data-slot="sidebar"] button').filter({ hasText: COPY.zh.navBilling }).first().click()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/account/billing')
  await expect(page.locator('[data-slot="sidebar-inset"] main')).toContainText(COPY.zh.ownerOnlyBilling)

  // Workspace back link preserves active language.
  const backLink = page.getByRole('link', { name: COPY.zh.backToWorkspace })
  await expect(backLink).toHaveAttribute('href', `/studio?lang=zh`)
  expect(writes).toEqual(['switch'])
})

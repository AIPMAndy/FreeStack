import { expect } from '@playwright/test'
import { marketingCopy } from '../../src/marketing/i18n'
import { test } from '../fixtures'

test('marketing links keep the document, locale and blog history while Studio opens a fresh page', async ({ page }) => {
  const documents: string[] = []
  page.on('request', request => {
    if (request.resourceType() === 'document') documents.push(new URL(request.url()).pathname)
  })
  await page.route('https://a7s.ai/js/a7s.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
  const [, response] = await Promise.all([page.waitForResponse('**/api/config'), page.goto('/landing?lang=zh')])
  expect(await response?.text()).toContain('href="/blog?lang=zh"')

  const nav = page.getByRole('navigation', { name: /^(Site navigation|网站导航)$/ })
  await nav.locator('a[href="/blog?lang=zh"]').press('Enter')
  await expect(page).toHaveURL(/\/blog\?lang=zh$/)
  await expect(nav.locator('[aria-current="page"]')).toHaveAttribute('href', '/blog?lang=zh')

  expect(documents).toEqual(['/landing'])

  // Projects may replace all sample posts or leave the blog empty.
  const cards = page.locator('main article')
  const articles = await cards.count()
  const links = cards.locator('h2 a[href^="/blog/"]')
  await expect(links).toHaveCount(articles)
  if (articles > 0) {
    const post = links.first()
    const href = await post.evaluate(anchor => (anchor as HTMLAnchorElement).href)
    await post.click()
    await expect(page).toHaveURL(href)
    await expect(page.locator('article h1')).toBeVisible()
    await page.locator('main a[href="/blog?lang=zh"]').first().click()
    await expect(page).toHaveURL(/\/blog\?lang=zh$/)
  }

  await page.getByRole('banner').getByRole('combobox', { name: /^(Language|语言|Sprache|Langue)$/ }).selectOption('de')
  await nav.locator('a[href="/landing?lang=de"]').click()
  await page.locator('main a[href="/waitlist?source=landing&lang=de"]').click()
  await expect(page).toHaveURL(/\/waitlist\?source=landing&lang=de$/)
  await expect(page.locator('html')).toHaveAttribute('lang', 'de')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/landing\?lang=de$/)
  expect(documents).toEqual(['/landing'])

  await page.locator('footer a[href="/pricing?lang=de"]').click()
  await expect(page).toHaveURL(/\/pricing\?lang=de$/)
  await page.locator('header > div > a[href="/landing?lang=de"]').click()
  await expect(page).toHaveURL(/\/landing\?lang=de$/)
  expect(documents).toEqual(['/landing'])

  await page.locator('header a[href="/studio?lang=de"]').click()
  await expect(page).toHaveURL(/\/studio\?lang=de$/)
  expect(documents).toEqual(['/landing', '/studio'])
})

test('waitlist search history restores the displayed and submitted locale', async ({ page }) => {
  await page.route('https://a7s.ai/js/a7s.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
  await page.route('**/api/marketing/waitlist', route => route.fulfill({ json: { ok: true, status: 'already_subscribed' } }))
  const original = '/waitlist?source=landing&lang=zh'
  await Promise.all([page.waitForResponse('**/api/config'), page.goto(original)])
  const nav = page.getByRole('navigation', { name: /^(Site navigation|网站导航)$/ })
  const language = page.getByRole('banner').getByRole('combobox', { name: /^(Language|语言|Sprache|Langue)$/ })
  async function expectLocale(locale: 'zh' | 'de') {
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await expect(language).toHaveValue(locale)
    await expect(page.locator('h1')).toHaveText(marketingCopy(locale).waitlist.title)
    await expect(nav.locator('a[href^="/blog"]')).toHaveAttribute('href', '/blog?lang=' + locale)
  }

  await nav.locator('a[href="/waitlist?lang=zh"]').click()
  await expect(page).toHaveURL('/waitlist?lang=zh')
  await language.selectOption('de')
  await expect(page).toHaveURL('/waitlist?lang=de')
  await expectLocale('de')

  await page.goBack()
  await expect(page).toHaveURL(original)
  await expectLocale('zh')
  await page.locator('#waitlist-email').fill('history@example.test')
  const [submit] = await Promise.all([
    page.waitForRequest('**/api/marketing/waitlist'),
    page.locator('form button[type=submit]').click(),
  ])
  expect(submit.postDataJSON()).toMatchObject({ source: 'landing', locale: 'zh' })

  await page.goForward()
  await expect(page).toHaveURL('/waitlist?lang=de')
  await expectLocale('de')
})

test.describe('waitlist history with a Chinese browser', () => {
  test.use({ locale: 'zh-CN' })

  for (const scenario of ['cleared storage', 'disabled storage', 'repeated lang']) {
    test(`back to the waitlist restores the original locale after a route change with ${scenario}`, async ({ page }) => {
      await page.route('https://a7s.ai/js/a7s.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
      await page.route('**/api/marketing/waitlist', route => route.fulfill({ json: { ok: true, status: 'already_subscribed' } }))
      const repeated = scenario === 'repeated lang'
      if (scenario === 'disabled storage') {
        await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
          get() { throw new DOMException('Storage disabled', 'SecurityError') },
        }))
      }
      const original = '/waitlist?plan=pro-monthly' + (repeated ? '&lang=zh&lang=de' : '') + '#form'
      await Promise.all([page.waitForResponse('**/api/config'), page.goto(original)])
      const language = page.getByRole('banner').getByRole('combobox', { name: /^(Language|语言|Sprache|Langue)$/ })
      await expect(language).toHaveValue('zh')
      await page.locator('header nav a[href="/landing?lang=zh"]').click()
      await expect(page).toHaveURL('/landing?lang=zh')
      await expect(page.locator('main a[href="/waitlist?source=landing&lang=zh"]')).toBeVisible()
      await language.selectOption('fr')
      await expect(page.locator('html')).toHaveAttribute('lang', 'fr')
      if (scenario === 'cleared storage') await page.evaluate(() => localStorage.clear())

      await page.goBack()
      await expect(page).toHaveURL(original)
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
      await expect(language).toHaveValue('zh')
      await expect(page.locator('h1')).toHaveText(marketingCopy('zh').waitlist.title)
      await page.locator('#waitlist-email').fill('history@example.test')
      const [submit] = await Promise.all([
        page.waitForRequest('**/api/marketing/waitlist'),
        page.locator('form button[type=submit]').click(),
      ])
      expect(submit.method()).toBe('POST')
      expect(submit.postDataJSON()).toMatchObject({ source: 'pro-monthly', locale: 'zh' })
    })
  }
})

test('switching locale preserves the plan and fragment and replaces the current entry', async ({ page }) => {
  await page.route('https://a7s.ai/js/a7s.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
  await page.addInitScript(() => localStorage.setItem('starter.language', 'fr'))
  await Promise.all([page.waitForResponse('**/api/config'), page.goto('/waitlist?plan=pro-monthly#form')])
  const language = page.getByRole('banner').getByRole('combobox', { name: /^(Language|语言|Sprache|Langue)$/ })
  await expect(language).toHaveValue('fr')
  const length = await page.evaluate(() => history.length)
  await language.selectOption('de')
  await expect(page).toHaveURL('/waitlist?plan=pro-monthly&lang=de#form')
  expect(await page.evaluate(() => history.length)).toBe(length)
})

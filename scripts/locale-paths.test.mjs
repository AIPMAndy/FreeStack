import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { previewPort, startPreview } from '../modules/marketing/tests/marketing/preview.mjs'

test('a generated marketing site only advertises configured translations and preserves legacy URLs', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'locale-paths-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  execFileSync(process.execPath, [fileURLToPath(new URL('create.mjs', import.meta.url)), '--target', cwd, '--modules', 'marketing'])
  const config = join(cwd, 'site.config.json')
  const site = JSON.parse(await readFile(config, 'utf8'))
  site.seo.siteUrl = 'https://product.example'
  site.seo.localePaths = {
    '/': ['zh'], '/privacy': ['zh'], '/waitlist': ['zh'], '/pricing': ['zh', 'de', 'zh', 'unknown'],
    '/account': ['zh'], '/api/config': ['zh'], '/studio': ['zh'],
  }
  await writeFile(config, JSON.stringify(site))
  execFileSync('pnpm', ['install', '--frozen-lockfile'], { cwd, stdio: 'pipe' })
  execFileSync('pnpm', ['run', 'build'], { cwd, stdio: 'pipe' })
  const server = await startPreview(cwd, await previewPort())
  t.after(server.close)
  const request = (path, lang = 'fr', method = 'GET') => fetch(server.url + path, {
    method, headers: { 'Accept-Language': lang }, redirect: 'manual', signal: AbortSignal.timeout(15000),
  })
  const repeated = 'source=email&k=1&source=&flag&k=2&note=hello%20world'
  for (const [from, to] of [
    ['/pricing?lang=zh&' + repeated, '/zh/pricing?' + repeated],
    ['/?lang=zh-CN', '/zh'], ['/zh/', '/zh'], ['/pricing?lang=en', '/pricing'],
    ['/pricing?plan=trial&lang=zh&source=email', '/zh/pricing?plan=trial&source=email'],
    ['/zh/pricing?lang=de', '/zh/pricing'], ['/en/pricing', '/pricing'],
  ]) {
    const response = await request(from)
    assert.equal(response.status, 301, from)
    assert.equal(response.headers.get('location'), to, from)
    assert.equal((await request(to)).status, 200, to)
  }
  // Also guard routes outside the language mapping against a second 307.
  for (const path of ['/pricing', '/blog', '/studio']) {
    assert.equal((await request(path + '?' + repeated)).status, 200, path)
  }
  assert.equal((await request('/zh/pricing?k=%5B1%2C2%5D')).status, 200)
  assert.equal((await request('/privacy?lang=zh', 'en', 'HEAD')).status, 301)
  for (const [path, lang] of [['/', 'en'], ['/zh', 'zh'], ['/pricing', 'en'], ['/zh/pricing', 'zh'], ['/de/pricing', 'de'], ['/zh/privacy', 'zh']]) {
    const res = await request(path, lang === 'en' ? 'zh' : 'en')
    assert.equal(res.status, 200, path)
    const html = await res.text()
    assert.ok(html.includes('<html lang="' + lang + '"'), path)
    assert.equal(html.match(/rel="canonical"/g)?.length, 1)
    assert.ok(html.includes('rel="canonical" href="https://product.example' + path + '"'), path)
    assert.ok(html.includes('property="og:url" content="https://product.example' + path + '"'), path)
    if (path.endsWith('/pricing')) {
      const alternates = [...html.matchAll(/hreflang="([^"]+)" href="([^"]+)"/gi)]
      assert.equal(alternates.length, 4)
      assert.deepEqual(Object.fromEntries(alternates.map(([, code, href]) => [code, href])), {
        en: 'https://product.example/pricing', zh: 'https://product.example/zh/pricing',
        de: 'https://product.example/de/pricing', 'x-default': 'https://product.example/pricing',
      })
      if (lang === 'zh') {
        assert.match(html, /<title>定价方案/)
        assert.ok(html.includes('href="/zh/waitlist?plan=pro-monthly"'))
      }
    }
  }
  const xml = await (await request('/sitemap.xml')).text()
  assert.equal(xml.match(/<loc>https:\/\/product\.example\/zh\/pricing<\/loc>/g)?.length, 1)
  assert.match(xml, /<loc>https:\/\/product\.example\/zh<\/loc>/)
  assert.doesNotMatch(xml, /\/(zh\/studio|fr\/pricing|zh\/blog|zh\/account|unknown\/pricing)</)
  for (const path of ['/zh/account', '/zh/studio', '/zh/api/config', '/fr/pricing', '/zh/landing']) {
    assert.equal((await request(path)).status, 404, path)
  }
  assert.match(await (await request('/landing', 'de')).text(), /<html lang="de"/)
  assert.match(await (await request('/pricing?lang=fr')).text(), /<html lang="fr"/)

  // Reuse the production preview without requiring browser binaries for regular unit tests.
  if (process.env.STARTER_LOCALE_BROWSER === 'true') {
    await t.test('history restores the destination metadata before and after reload', async t => {
      const { chromium, expect } = createRequire(join(cwd, 'package.json'))('@playwright/test')
      const browser = await chromium.launch()
      t.after(() => browser.close())
      const page = await browser.newPage({ locale: 'ja-JP' })
      await page.route('**/*', route => route.request().url().startsWith(server.url + '/') ? route.continue() : route.abort())
      let documents = 0
      page.on('request', req => { if (req.resourceType() === 'document') documents++ })
      const readHead = html => {
        const doc = html ? new DOMParser().parseFromString(html, 'text/html') : document
        return {
          lang: doc.documentElement.lang,
          title: doc.title,
          description: doc.querySelector('meta[name=description]')?.content,
          canonical: doc.querySelector('link[rel=canonical]')?.href,
          share: doc.querySelector('meta[property="og:url"]')?.content,
          alternates: [...doc.querySelectorAll('link[hreflang]')].map(link => link.hreflang + '=' + link.href).sort(),
        }
      }
      const language = page.getByLabel('Language', { exact: true })
      for (const [path, next] of [['/zh/pricing', 'fr'], ['/zh/pricing', 'de'], ['/pricing', 'fr']]) {
        const target = server.url + path
        const [, response] = await Promise.all([page.waitForResponse('**/api/config'), page.goto(target)])
        const initialCount = documents
        const ssr = await page.evaluate(readHead, await response.text())
        const expectHead = () => expect.poll(() => page.evaluate(readHead)).toEqual(ssr)
        await expectHead()
        await Promise.all([
          page.waitForResponse('**/api/config'),
          page.locator('.mkt-header .mkt-nav a[href*="landing"]').click(),
        ])
        await expect(page).toHaveURL(/\/landing(\?|$)/)
        await language.selectOption(next)
        await expect(page).toHaveURL(new RegExp('lang=' + next + '$'))
        await page.goBack()
        await expect(page).toHaveURL(target)
        await expectHead()
        await page.goForward()
        await expect(language).toHaveValue(next)
        await page.goBack()
        await expectHead()
        assert.equal(documents, initialCount, 'history navigation must stay in the same document')
        await page.reload()
        await expectHead()
      }
    })
  }
})

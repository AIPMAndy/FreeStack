import { readFileSync } from 'node:fs'
import { expect, type Page } from '@playwright/test'
import { fixture, seedIdentity } from '../commerce/tests/fixture.ts'
import { createTeam } from '../src/commerce/accounts.ts'
import { digest, token } from '../src/commerce/db.ts'
import { commerce } from '../src/commerce/worker.ts'
import { locales, messages } from '../src/commerce/messages.ts'
import { resourceCopy } from '../src/commerce/resource-copy.ts'
import { getAuthCopy } from '../src/commerce/auth/auth-copy.ts'
import { test } from './fixtures'
import site from '../site.config.json' with { type: 'json' }

test.skip('officialDemo' in site && site.officialDemo === true, 'Self-hosted accounts only.')

const langSelect = (page: Page) => page.locator('header select').filter({ has: page.locator('option[value="zh"]') }).first()
const workspaceSelect = (page: Page) => page.getByLabel(getAuthCopy('en').workspaceSwitchLabel)

test('private files and one-time keys follow the active session across standalone subpages and tabs', async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  const { sqlite, db, env } = fixture()
  sqlite.exec(readFileSync('commerce/migrations/0005_resources.sql', 'utf8'))
  sqlite.exec(readFileSync('media/migrations/0001_media_jobs.sql', 'utf8'))
  sqlite.prepare('UPDATE starter_environment SET origin = ?').run(baseURL!)
  const { context, cookie } = await seedIdentity(sqlite, 'local')
  const team = await createTeam(db, context, token())
  const task = crypto.randomUUID(), job = crypto.randomUUID()
  const key = 'media/' + await digest(context.accountId) + '/' + job + '/3/copy.txt'
  sqlite.prepare(`INSERT INTO starter_tasks (id, account_id, actor, task_key, input_hash, units, state, created)
    VALUES (?, ?, ?, 'offline-output', 'input', 0, 'spent', unixepoch())`).run(task, context.accountId, context.userId)
  sqlite.prepare(`INSERT INTO starter_media_jobs (id, task_id, account_id, task_key, input_hash, status, units, details, next_at, created_at)
    VALUES (?, ?, ?, 'offline-output', 'input', 'succeeded', 1, ?, 0, ?)`)
    .run(job, task, context.accountId, JSON.stringify({ files: { copy: key } }), Date.now())
  const bucket = {
    async get(name: string) { return name === key ? { body: new Response('test').body!, size: 4 } : null },
    async delete() {},
  }
  const [name, value] = cookie.split('=')
  await page.context().addCookies([{ name, value, url: baseURL!, httpOnly: true }])
  let fail = false
  let scoped = 0
  await page.context().route('**/api/commerce/**', async route => {
    const browser = route.request()
    const request = new Request(browser.url(), { method: browser.method(), headers: await browser.allHeaders(), body: browser.postData() })
    if (/\/(files|keys)\b/.test(new URL(request.url).pathname)) {
      expect(request.headers.has('X-Account-Scope') && request.headers.has('X-Account-Session')).toBe(true)
      scoped++
      if (fail) {
        fail = false
        return route.fulfill({ status: 503, json: { error: 'commerce_retry' } })
      }
    }
    const response = await commerce(request, { ...env, COMMERCE_ORIGIN: baseURL, MEDIA_BUCKET: bucket })
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
  })

  // Legacy #files hash redirects to the standalone /account/files subpage.
  await page.goto('/account?lang=en#files')
  await expect.poll(() => new URL(page.url()).pathname).toBe('/account/files')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 })
    for (const lang of locales) {
      await langSelect(page).selectOption(lang)
      const t = resourceCopy(lang)
      await expect(page.locator('#files h2')).toHaveText(t.files)
      await expect(page.locator('#files li')).toHaveCount(1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  }

  await langSelect(page).selectOption('en')
  await page.locator('#files select').selectOption('image')
  await expect(page.locator('#files [role=status]')).toHaveText(resourceCopy('en').empty)
  fail = true
  await page.locator('#files select').selectOption('copy')
  await page.locator('#files [role=status] button').press('Enter')
  const download = page.waitForEvent('download')
  await page.locator('#files li button').first().click()
  expect((await download).suggestedFilename()).toBe('launch-copy.txt')
  await page.locator('#files li button').last().press('Enter')
  await expect(page.locator('#files dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('#files dialog')).toBeHidden()

  // API keys live on their own /account/apikeys subpage and sync scope across tabs.
  const second = await page.context().newPage()
  await second.goto('/account/apikeys?lang=en')
  await expect(second.locator('#keys input')).toBeEditable()
  await second.locator('#keys input').fill('Notebook')
  await second.locator('#keys input').press('Enter')
  await expect(second.locator('#keys dialog')).toBeVisible()
  expect(await second.locator('#keys output').evaluate(e => e.textContent?.length)).toBe(64)

  await page.goto('/account/apikeys?lang=en')
  await expect(page.locator('#keys li')).toContainText('Notebook')
  await second.locator('#keys dialog button').first().click()
  await expect(second.locator('#keys dialog')).toBeHidden()

  await workspaceSelect(second).selectOption(team)
  await expect(workspaceSelect(page)).toHaveValue(team)
  await expect(page.locator('#keys output, #keys li')).toHaveCount(0)
  await expect(page.locator('#keys input')).toHaveValue('')

  await workspaceSelect(second).selectOption(context.accountId)
  await expect(page.locator('#keys li')).toContainText('Notebook')
  await expect(page.locator('#keys output')).toHaveCount(0)

  // Revoke key from page: click revoke button then confirm in dialog.
  await page.locator('#keys li button').first().click()
  await page.locator('#keys dialog button').last().click()
  await expect(page.locator('#keys li')).toContainText('Revoked')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('#keys').screenshot({ path: info.outputPath('revoked-mobile.png') })

  // Logout in second tab removes keys on first tab and redirects both to /sign-in.
  await second.locator('button:has(svg.lucide-log-out)').first().click()
  await expect(second).toHaveURL(/\/sign-in/)
  await expect(page).toHaveURL(/\/sign-in/, { timeout: 20_000 })
  await expect(page.locator('#keys, #files')).toHaveCount(0)
  await expect(messages.en.signOut.length).toBeGreaterThan(0)
  expect(scoped).toBeGreaterThan(4)
  await second.close()
})

import { existsSync } from 'node:fs'
import { expect } from '@playwright/test'
import site from '../site.config.json' with { type: 'json' }
import { translations } from '../src/i18n'
import { test } from './fixtures'

const official = 'officialDemo' in site && site.officialDemo === true
const role = official ? 'official' : 'product'
const officialDark = 'rgb(20, 19, 17)'
const officialLight = 'rgb(250, 248, 243)'
const officialSurface = 'rgb(35, 33, 29)'

async function readColors(locator: import('@playwright/test').Locator) {
  return locator.evaluate(el => {
    const cs = getComputedStyle(el)
    return { bg: cs.backgroundColor, fg: cs.color }
  })
}

for (const lang of ['zh', 'en'] as const) {
  for (const width of [1440, 390]) {
    test(role + ' follows system appearance in ' + lang + ' at ' + width, async ({ page }, info) => {
      test.skip(!existsSync('src/features/installed/launch-assistant.ts'), 'Requires the launch assistant.')
      const text = translations[lang]
      const shot = (name: string, fullPage = false) => page.screenshot({
        path: info.outputPath([role, name, lang, width].join('-') + '.png'), fullPage,
      })
      const root = page.locator('html')
      const action = page.locator('.composer .primary')
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.route('https://a7s.ai/js/a7s.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
      await page.addInitScript(value => localStorage.setItem('starter.language', value), lang === 'zh' ? 'en' : 'zh')
      await Promise.all([page.waitForResponse('**/api/config'), page.goto('/?lang=' + lang)])
      await expect(root).toHaveAttribute('lang', lang)

      const darkRootColors = await readColors(root)
      expect(darkRootColors.bg).not.toBe(darkRootColors.fg)
      if (official) {
        await expect(root).toHaveCSS('background-color', officialDark)
        await expect(page.locator('.brand')).toHaveText('FreeStack')
        await expect(page).toHaveTitle('FreeStack')
        await expect(action).toBeEnabled()
        await expect(page.locator('.wish')).toHaveCSS('background-color', officialSurface)
        await expect(action).toHaveCSS('color', officialDark)
        await expect(action).toBeInViewport({ ratio: 1 })
        await shot('wish-dark')
        const idea = page.locator('.wish textarea')
        const sample = await idea.inputValue()
        expect(sample.length).toBeGreaterThan(10)
        await page.emulateMedia({ colorScheme: 'light' })
        await expect(root).toHaveCSS('background-color', officialLight)
        await expect(idea).toHaveValue(sample)
        await shot('wish-light')
        await page.emulateMedia({ colorScheme: 'dark' })
        await page.locator('.try-tool').click()
      } else {
        await expect(page.locator('.wish, .start-links')).toHaveCount(0)
      }

      const login = page.locator('.login-panel')
      if (official) {
        await expect(login).toHaveCSS('background-color', officialSurface)
      } else {
        const loginColors = await readColors(login)
        expect(loginColors.bg).not.toBe(loginColors.fg)
      }
      await expect(page.getByLabel(text.code)).toBeVisible()
      await shot('login-dark')
      await page.getByLabel(text.code).fill(process.env.STUDIO_TEST_CODE!)
      await login.getByRole('button', { name: text.login }).click()
      await expect(page.getByLabel(text.brief)).toBeVisible()
      if (official) {
        await expect(page.locator('.composer')).toHaveCSS('background-color', officialSurface)
      }
      await expect(action).toBeDisabled()
      await page.getByRole('button', { name: text.useExample }).click()
      await expect(action).toBeEnabled()
      if (official) {
        await expect(action).toHaveCSS('color', officialDark)
      }
      await shot('studio-dark')

      await page.emulateMedia({ colorScheme: 'light' })
      if (official) {
        await expect(root).toHaveCSS('background-color', officialLight)
        await expect(action).toHaveCSS('background-color', 'rgb(29, 28, 26)')
      } else {
        // The system theme listener applies the new scheme on a media query change event.
        await expect(root).toHaveAttribute('data-theme', 'light')
        const lightRootColors = await readColors(root)
        expect(lightRootColors.bg).not.toBe(darkRootColors.bg)
        expect(lightRootColors.bg).not.toBe(lightRootColors.fg)
      }
      await expect(page.getByLabel(text.brief)).toHaveValue(text.samplePrompt)
      await shot('studio-light')

      await page.emulateMedia({ colorScheme: 'dark' })
      await action.click()
      if (official) {
        await expect(page.locator('.result')).toHaveCSS('background-color', officialSurface)
      }
      await expect.poll(() => page.locator('video').evaluate(v => (v as HTMLVideoElement).duration)).toBeCloseTo(15, 2)
      await expect(page.getByRole('button', { name: text.bundle })).toBeEnabled()
      expect(await root.evaluate(el => el.scrollWidth)).toBe(width)
      await page.evaluate(() => window.scrollTo(0, 0))
      await shot('result-dark', true)
    })
  }
}

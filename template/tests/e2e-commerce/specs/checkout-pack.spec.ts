import { expect, test } from '@playwright/test'
import { fetchE2EState, getBaseUrl, isolateMockNetwork, readEntitlements, registerTestUser, startCheckout } from './helpers.ts'

test.describe('Pack checkout across all three payment adapters (real signatures)', () => {
  for (const [provider, sku] of [
    ['stripe', 'pack-100-stripe'],
    ['dodo', 'pack-100-dodo'],
    ['waffo', 'pack-100-waffo'],
  ] as const) {
    test(`${provider} pack checkout redirects through mock cashier and grants 100 credits`, async ({ context, page }) => {
      const baseUrl = getBaseUrl()
      await isolateMockNetwork(context, baseUrl)
      const user = await registerTestUser(page, baseUrl, provider)

      const checkout = await startCheckout(page, baseUrl, user.authHeaders, sku)
      expect(checkout.ok).toBe(true)
      expect(checkout.data.url).toMatch(/^https:\/\/mock-cashier\.local\/__e2e-cashier\?/)
      const orderId = checkout.data.order!

      await page.goto(checkout.data.url!)
      await expect(page.getByRole('heading', { name: `Mock Cashier (${provider})` })).toBeVisible()
      await page.getByRole('button', { name: 'Complete Payment' }).click()
      await page.waitForURL(`${baseUrl}/account*`)

      const ent = await readEntitlements(page, baseUrl, user.authHeaders)
      expect(ent.units).toBe(100)

      const state = await fetchE2EState(page, baseUrl)
      const order = state.orders.find((o) => o.id === orderId)
      expect(order?.status).toBe('paid')
      const charge = state.charges.find((c) => c.order_id === orderId)
      expect(charge?.units).toBe(100)
      expect(state.ledger.filter((l) => l.batch_id === charge?.id && l.action === 'grant').length).toBe(1)
    })
  }
})

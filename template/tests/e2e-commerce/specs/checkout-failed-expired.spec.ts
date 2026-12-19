import { expect, test } from '@playwright/test'
import { fetchE2EState, getBaseUrl, isolateMockNetwork, readEntitlements, registerTestUser, startCheckout } from './helpers.ts'

test.describe('Failed and expired checkouts grant zero credits', () => {
  test('Stripe failed payment and expired session leave balance at 0', async ({ context, page }) => {
    const baseUrl = getBaseUrl()
    await isolateMockNetwork(context, baseUrl)
    const user = await registerTestUser(page, baseUrl, 'fail')

    const failedOrder = await startCheckout(page, baseUrl, user.authHeaders, 'pack-100-stripe')
    expect(failedOrder.ok).toBe(true)
    const resFail = await page.request.post(`${baseUrl}/__e2e-cashier/complete`, {
      data: { orderId: failedOrder.data.order, action: 'failed' },
    })
    expect(resFail.ok()).toBe(true)

    const expiredOrder = await startCheckout(page, baseUrl, user.authHeaders, 'pack-100-stripe')
    expect(expiredOrder.ok).toBe(true)
    const resExp = await page.request.post(`${baseUrl}/__e2e-cashier/complete`, {
      data: { orderId: expiredOrder.data.order, action: 'expired' },
    })
    expect(resExp.ok()).toBe(true)

    const ent = await readEntitlements(page, baseUrl, user.authHeaders)
    expect(ent.units).toBe(0)

    const state = await fetchE2EState(page, baseUrl)
    expect(state.orders.find((o) => o.id === failedOrder.data.order)?.status).toBe('failed')
    expect(state.orders.find((o) => o.id === expiredOrder.data.order)?.status).toBe('failed')
    expect(state.charges.filter((c) => c.order_id === failedOrder.data.order || c.order_id === expiredOrder.data.order)).toHaveLength(0)
  })
})

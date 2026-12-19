import { expect, test } from '@playwright/test'
import { fetchE2EState, getBaseUrl, isolateMockNetwork, readEntitlements, registerTestUser, startCheckout } from './helpers.ts'

test.describe('Webhook idempotency and replay safety', () => {
  test('replaying the same eventId or same paymentRef grants credits exactly once', async ({ context, page }) => {
    const baseUrl = getBaseUrl()
    await isolateMockNetwork(context, baseUrl)
    const user = await registerTestUser(page, baseUrl, 'replay')

    const checkout = await startCheckout(page, baseUrl, user.authHeaders, 'pack-100-stripe')
    expect(checkout.ok).toBe(true)
    const orderId = checkout.data.order!
    const paymentRef = `pi_replay_${orderId.slice(0, 10)}`
    const eventId = `evt_replay_${orderId.slice(0, 10)}`

    const first = await page.request.post(`${baseUrl}/__e2e-cashier/complete`, {
      data: { orderId, action: 'paid', eventId, paymentRef },
    })
    expect(first.ok()).toBe(true)

    const dupEvent = await page.request.post(`${baseUrl}/__e2e-cashier/complete`, {
      data: { orderId, action: 'paid', eventId, paymentRef },
    })
    expect(dupEvent.ok()).toBe(true)

    const dupPayment = await page.request.post(`${baseUrl}/__e2e-cashier/complete`, {
      data: { orderId, action: 'paid', eventId: `${eventId}_second`, paymentRef },
    })
    expect(dupPayment.ok()).toBe(true)

    const ent = await readEntitlements(page, baseUrl, user.authHeaders)
    expect(ent.units).toBe(100)

    const state = await fetchE2EState(page, baseUrl)
    const charges = state.charges.filter((c) => c.order_id === orderId)
    expect(charges).toHaveLength(1)
    expect(state.ledger.filter((l) => l.batch_id === charges[0].id && l.action === 'grant')).toHaveLength(1)
  })
})

import { expect, test } from '@playwright/test'
import { buildStripeRefundResponse } from '../contract-fixtures/stripe.ts'
import { deliverWebhook, fetchE2EState, getBaseUrl, isolateMockNetwork, readEntitlements, registerTestUser, startCheckout } from './helpers.ts'

test.describe('Full and partial refund convergence', () => {
  test('partial refund queues manual review without reclaiming; full refund reclaims balance cleanly', async ({ context, page }) => {
    const baseUrl = getBaseUrl()
    await isolateMockNetwork(context, baseUrl)
    const user = await registerTestUser(page, baseUrl, 'refund')

    const checkout = await startCheckout(page, baseUrl, user.authHeaders, 'pack-100-stripe')
    const orderId = checkout.data.order!
    const paymentRef = `pi_ref_${orderId.slice(0, 10)}`
    const paid = await page.request.post(`${baseUrl}/__e2e-cashier/complete`, {
      data: { orderId, action: 'paid', paymentRef },
    })
    expect(paid.ok()).toBe(true)
    expect((await readEntitlements(page, baseUrl, user.authHeaders)).units).toBe(100)

    // Partial refund (300 of 1000) -> enters billing reviews, keeps 100 credits until operator decision.
    const partialRes = await deliverWebhook(page, baseUrl, {
      provider: 'stripe',
      body: {
        id: `evt_pref_${orderId.slice(0, 8)}`,
        type: 'refund.updated',
        created: Math.floor(Date.now() / 1000),
        livemode: false,
        data: { object: { id: `re_part_${orderId.slice(0, 8)}` } },
      },
      upstream: {
        [`/v1/refunds/re_part_${orderId.slice(0, 8)}`]: buildStripeRefundResponse({
          refundRef: `re_part_${orderId.slice(0, 8)}`,
          paymentRef,
          amount: 300,
          originalAmount: 1000,
          currency: 'USD',
          full: false,
        }),
      },
    })
    expect(partialRes.ok).toBe(true)
    expect((await readEntitlements(page, baseUrl, user.authHeaders)).units).toBe(100)

    const afterPartial = await fetchE2EState(page, baseUrl)
    const partialRow = afterPartial.refunds.find((r) => r.refund_ref === `re_part_${orderId.slice(0, 8)}`)
    expect(partialRow?.status).toBe('review')
    expect(partialRow?.full_confirmed).toBe(0)

    // Full refund (1000 of 1000) -> reclaims remaining 100 credits.
    const fullRes = await deliverWebhook(page, baseUrl, {
      provider: 'stripe',
      body: {
        id: `evt_fref_${orderId.slice(0, 8)}`,
        type: 'refund.updated',
        created: Math.floor(Date.now() / 1000) + 1,
        livemode: false,
        data: { object: { id: `re_full_${orderId.slice(0, 8)}` } },
      },
      upstream: {
        [`/v1/refunds/re_full_${orderId.slice(0, 8)}`]: buildStripeRefundResponse({
          refundRef: `re_full_${orderId.slice(0, 8)}`,
          paymentRef,
          amount: 1000,
          originalAmount: 1000,
          currency: 'USD',
          full: true,
        }),
      },
    })
    expect(fullRes.ok).toBe(true)
    expect((await readEntitlements(page, baseUrl, user.authHeaders)).units).toBe(0)

    const afterFull = await fetchE2EState(page, baseUrl)
    expect(afterFull.charges.find((c) => c.order_id === orderId)?.refunded).toBe(1)
  })
})

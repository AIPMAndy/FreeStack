import { expect, test } from '@playwright/test'
import { buildStripeRefundResponse } from '../contract-fixtures/stripe.ts'
import { deliverWebhook, fetchE2EState, getBaseUrl, isolateMockNetwork, readEntitlements, registerTestUser, startCheckout } from './helpers.ts'

test.describe('Tri-state dispute lifecycle and lost->refund convergence', () => {
  test('open freezes credits, won unfreezes credits, and lost reclaims once without double debit on later refund', async ({ context, page }) => {
    const baseUrl = getBaseUrl()
    await isolateMockNetwork(context, baseUrl)
    const nowSec = Math.floor(Date.now() / 1000)

    // Case A: open -> won unfreezes cleanly.
    const wonUser = await registerTestUser(page, baseUrl, 'dspwon')
    const wonCo = await startCheckout(page, baseUrl, wonUser.authHeaders, 'pack-100-stripe')
    const wonPay = `pi_dwon_${wonCo.data.order!.slice(0, 10)}`
    await page.request.post(`${baseUrl}/__e2e-cashier/complete`, {
      data: { orderId: wonCo.data.order, action: 'paid', paymentRef: wonPay },
    })
    expect((await readEntitlements(page, baseUrl, wonUser.authHeaders)).units).toBe(100)

    const openWon = await deliverWebhook(page, baseUrl, {
      provider: 'stripe',
      body: {
        id: `evt_dw_open_${nowSec}`,
        type: 'charge.dispute.created',
        created: nowSec + 10,
        livemode: false,
        data: { object: { id: `du_won_${nowSec}`, payment_intent: wonPay, amount: 1000, currency: 'usd', status: 'needs_response' } },
      },
    })
    expect(openWon.ok).toBe(true)
    expect((await readEntitlements(page, baseUrl, wonUser.authHeaders)).units).toBe(0)

    const closeWon = await deliverWebhook(page, baseUrl, {
      provider: 'stripe',
      body: {
        id: `evt_dw_won_${nowSec}`,
        type: 'charge.dispute.closed',
        created: nowSec + 20,
        livemode: false,
        data: { object: { id: `du_won_${nowSec}`, payment_intent: wonPay, amount: 1000, currency: 'usd', status: 'won' } },
      },
    })
    expect(closeWon.ok).toBe(true)
    expect((await readEntitlements(page, baseUrl, wonUser.authHeaders)).units).toBe(100)

    // Case B: open -> lost -> full refund converges with reclaim_applied = 1 and balance 0 (no double reclaim).
    const lostUser = await registerTestUser(page, baseUrl, 'dsplost')
    const lostCo = await startCheckout(page, baseUrl, lostUser.authHeaders, 'pack-100-stripe')
    const lostPay = `pi_dlost_${lostCo.data.order!.slice(0, 10)}`
    await page.request.post(`${baseUrl}/__e2e-cashier/complete`, {
      data: { orderId: lostCo.data.order, action: 'paid', paymentRef: lostPay },
    })

    await deliverWebhook(page, baseUrl, {
      provider: 'stripe',
      body: {
        id: `evt_dl_open_${nowSec}`,
        type: 'charge.dispute.created',
        created: nowSec + 30,
        livemode: false,
        data: { object: { id: `du_lost_${nowSec}`, payment_intent: lostPay, amount: 1000, currency: 'usd', status: 'needs_response' } },
      },
    })
    expect((await readEntitlements(page, baseUrl, lostUser.authHeaders)).units).toBe(0)

    const lostRes = await deliverWebhook(page, baseUrl, {
      provider: 'stripe',
      body: {
        id: `evt_dl_lost_${nowSec}`,
        type: 'charge.dispute.closed',
        created: nowSec + 40,
        livemode: false,
        data: { object: { id: `du_lost_${nowSec}`, payment_intent: lostPay, amount: 1000, currency: 'usd', status: 'lost' } },
      },
    })
    expect(lostRes.ok).toBe(true)

    // Subsequent refund webhook for the already-reclaimed payment must converge without negative balance.
    const refAfterLost = await deliverWebhook(page, baseUrl, {
      provider: 'stripe',
      body: {
        id: `evt_dl_ref_${nowSec}`,
        type: 'refund.updated',
        created: nowSec + 50,
        livemode: false,
        data: { object: { id: `re_after_lost_${nowSec}` } },
      },
      upstream: {
        [`/v1/refunds/re_after_lost_${nowSec}`]: buildStripeRefundResponse({
          refundRef: `re_after_lost_${nowSec}`,
          paymentRef: lostPay,
          amount: 1000,
          originalAmount: 1000,
          currency: 'USD',
          full: true,
        }),
      },
    })
    expect(refAfterLost.ok).toBe(true)
    expect((await readEntitlements(page, baseUrl, lostUser.authHeaders)).units).toBe(0)

    const state = await fetchE2EState(page, baseUrl)
    const lostDispute = state.disputes.find((d) => d.payment_ref === lostPay)
    expect(lostDispute?.status).toBe('lost')
    expect(lostDispute?.reclaim_applied).toBe(1)
    const lostCharge = state.charges.find((c) => c.payment_ref === lostPay)
    expect(state.ledger.filter((l) => l.batch_id === lostCharge?.id && l.action === 'reclaim')).toHaveLength(1)
  })
})

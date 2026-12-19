import { expect, test } from '@playwright/test'
import { buildStripeInvoiceResponse } from '../contract-fixtures/stripe.ts'
import { deliverWebhook, getBaseUrl, isolateMockNetwork, randomKey, registerTestUser, seedHelper, startCheckout } from './helpers.ts'

test.describe('Active subscription duplicate checkout guard', () => {
  test('second subscription checkout for an account with an active paid subscription returns 409', async ({ context, page }) => {
    const baseUrl = getBaseUrl()
    await isolateMockNetwork(context, baseUrl)
    const user = await registerTestUser(page, baseUrl, 'dupsub')

    const first = await startCheckout(page, baseUrl, user.authHeaders, 'pro-monthly-stripe', randomKey('subA'))
    expect(first.status).toBe(200)
    const orderId = first.data.order!

    const meta = (await seedHelper(page, baseUrl, { op: 'order_proof', orderId })) as {
      productRef: string
      minorAmount: number
      currency: string
      proof: string
    }
    const nowSec = Math.floor(Date.now() / 1000)
    const invoiceRef = `in_sub_${orderId.slice(0, 10)}`
    const subRef = `sub_e2e_${orderId.slice(0, 10)}`
    const paymentRef = `pi_sub_${orderId.slice(0, 10)}`

    const paid = await deliverWebhook(page, baseUrl, {
      provider: 'stripe',
      body: {
        id: `evt_sub_paid_${orderId.slice(0, 8)}`,
        type: 'invoice.paid',
        created: nowSec,
        livemode: false,
        data: { object: { id: invoiceRef } },
      },
      upstream: {
        [`/v1/invoices/${invoiceRef}`]: buildStripeInvoiceResponse({
          invoiceRef,
          subscriptionRef: subRef,
          paymentRef,
          orderId,
          proof: meta.proof,
          productRef: meta.productRef,
          amount: meta.minorAmount,
          currency: meta.currency,
          customerRef: `cus_sub_${orderId.slice(0, 8)}`,
          starts: nowSec - 60,
          expires: nowSec + 30 * 86400,
        }),
      },
    })
    expect(paid.ok).toBe(true)

    const duplicate = await startCheckout(page, baseUrl, user.authHeaders, 'pro-monthly-stripe', randomKey('subB'))
    expect(duplicate.status).toBe(409)
    expect(duplicate.data.error).toBe('subscription_already_active')
  })
})

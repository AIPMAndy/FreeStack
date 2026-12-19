import { expect, test } from '@playwright/test'
import { fetchE2EState, getBaseUrl, isolateMockNetwork, readEntitlements, registerTestUser, seedHelper } from './helpers.ts'

test.describe('Redeem code email verification gate and in-use revocation', () => {
  test('unverified account is blocked with 403; verified account redeems subscription and revocation ends entitlement', async ({ context, page }) => {
    const baseUrl = getBaseUrl()
    await isolateMockNetwork(context, baseUrl)
    const user = await registerTestUser(page, baseUrl, 'redeem')
    const code = 'E2E-SUBS-2026-TEST'
    await seedHelper(page, baseUrl, {
      op: 'create_redeem_batch',
      batchNo: 'E2EBATCH1',
      kind: 'subscription',
      code,
      credits: 200,
      planSku: 'pro-monthly-stripe',
      durationDays: 30,
    })

    // Ensure email is unverified first.
    await seedHelper(page, baseUrl, { op: 'set_email_verified', userId: user.userId, emailVerified: 0 })
    const blocked = await page.request.post(`${baseUrl}/api/commerce/redeem-code`, {
      headers: user.authHeaders,
      data: { code },
    })
    expect(blocked.status()).toBe(403)

    // Verify email and redeem successfully.
    await seedHelper(page, baseUrl, { op: 'set_email_verified', userId: user.userId, emailVerified: 1 })
    const okRedeem = await page.request.post(`${baseUrl}/api/commerce/redeem-code`, {
      headers: user.authHeaders,
      data: { code },
    })
    expect(okRedeem.ok()).toBe(true)

    const beforeRevoke = await readEntitlements(page, baseUrl, user.authHeaders)
    expect(beforeRevoke.units).toBe(200)

    const stateBefore = await fetchE2EState(page, baseUrl)
    const rec = stateBefore.redeemRecords.find((r) => r.code === code)
    expect(rec).toBeTruthy()
    expect(stateBefore.serviceWindows.some((w) => w.order_id === rec!.order_id && w.status === 'active')).toBe(true)

    // Revoke in-use subscription redeem record -> service window ends and credits reclaimed.
    await seedHelper(page, baseUrl, { op: 'revoke_redeem_record', recordId: rec!.id })
    const afterRevoke = await readEntitlements(page, baseUrl, user.authHeaders)
    expect(afterRevoke.units).toBe(0)
    const stateAfter = await fetchE2EState(page, baseUrl)
    expect(stateAfter.serviceWindows.find((w) => w.order_id === rec!.order_id)?.status).toBe('refunded')
  })
})

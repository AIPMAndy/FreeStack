import assert from 'node:assert/strict'
import test from 'node:test'
import { commerceAdminOperations } from '../../src/commerce/admin-operations.ts'
import { applyEvent, paymentProof, secureReceiptUrl, type PaymentAdapter } from '../../src/commerce/billing.ts'
import { chunkByD1Params, D1_SAFE_PARAM_BUDGET } from '../../src/commerce/d1-chunk.ts'
import {
  createRedeemBatch,
  exportRedeemCodesCsv,
  redeemTimelineProvider,
  revokeRedeemRecord,
  toggleRedeemCodeStatus,
} from '../../src/commerce/redeem.ts'
import { reserveTask, settleTask } from '../../src/commerce/tasks.ts'
import { commerce } from '../../src/commerce/worker.ts'
import { fixture, request, seedIdentity } from './fixture.ts'

const rootPrincipal = {
  actorId: 'owner:test',
  actorType: 'human' as const,
  kind: 'owner' as const,
  isRootOwner: true,
  capabilities: new Set<string>(['*']),
}

test('D1 chunk helper enforces safe <=80 parameter chunks and redeem batch inserts 120 codes atomically', async () => {
  const chunks = chunkByD1Params(Array.from({ length: 120 }, (_, i) => `C-${i}`), 3)
  assert.ok(chunks.length >= 5)
  for (const chunk of chunks) {
    assert.ok(chunk.length * 3 <= D1_SAFE_PARAM_BUDGET)
  }

  const f = fixture()
  const created = await createRedeemBatch(f.db as never, f.env, 'test', rootPrincipal, {
    name: '=LAUNCH_GIFT',
    kind: 'credits',
    credits: 100,
    totalCodes: 120,
    prefix: 'LAUNCH',
  })
  assert.equal(created.codes.length, 120)
  assert.equal(created.batch.availableCodes, 120)

  const exported = await exportRedeemCodesCsv(f.db as never, f.env, 'test', { batchNo: created.batch.batchNo })
  assert.equal(exported.count, 120)
  assert.match(exported.csv, /'=LAUNCH_GIFT/)
  assert.match(exported.csv, /https:\/\/starter\.example\.test\/account\/redeem\?code=LAUNCH-/)
})

test('redeem codes obey COMMERCE_REDEEM_ENABLED toggle, prevent concurrent double-claim, and reclaim only unused credits on revoke', async () => {
  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'redeem-user')
  const second = await seedIdentity(f.sqlite, 'redeem-user-2')

  // Disabled by default: status omits canRedeem, endpoints 404.
  const disabledStatus = await (await commerce(request('status'), f.env)).json()
  assert.equal(disabledStatus.canRedeem, undefined)
  assert.equal(
    (await commerce(request('redeem-code', { code: 'GIFT-AAAA-BBBB-CCCC' }, cookie, `${context.accountId}:0`), f.env)).status,
    404,
  )

  const envWithRedeem = { ...f.env, COMMERCE_REDEEM_ENABLED: 'true' }
  const enabledStatus = await (await commerce(request('status'), envWithRedeem)).json()
  assert.equal(enabledStatus.canRedeem, true)

  const batch = await createRedeemBatch(f.db as never, envWithRedeem, 'test', rootPrincipal, {
    name: 'Spring 100 Credits',
    kind: 'credits',
    credits: 100,
    totalCodes: 3,
    prefix: 'SPR',
  })
  const [codeA, codeB, codeC] = batch.codes

  // Toggle disable blocks redemption until re-enabled.
  await toggleRedeemCodeStatus(f.db as never, 'test', rootPrincipal, { code: codeC, enabled: false })
  const disabledRes = await commerce(
    request('redeem-code', { code: codeC }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(disabledRes.status, 409)

  // Concurrent race on the same code across two accounts: strictly 1 succeeds, 1 fails with 409.
  const [r1, r2] = await Promise.all([
    commerce(request('redeem-code', { code: codeA }, cookie, `${context.accountId}:0`), envWithRedeem),
    commerce(request('redeem-code', { code: codeA }, second.cookie, `${second.context.accountId}:0`), envWithRedeem),
  ])
  const statuses = [r1.status, r2.status].sort()
  assert.deepEqual(statuses, [200, 409])

  const winner = r1.status === 200 ? { context, cookie, body: await r1.json() } : { context: second.context, cookie: second.cookie, body: await r2.json() }
  assert.equal(winner.body.creditsGranted, 100)

  // Same account cannot redeem a second code from the same batch (UNIQUE batch_no, account_id).
  const dupBatch = await commerce(
    request('redeem-code', { code: codeB }, winner.cookie, `${winner.context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(dupBatch.status, 409)
  assert.equal((await dupBatch.json()).error, 'redeem_batch_already_claimed')

  // Spend 35 credits from the redeemed batch, leaving 65 unused.
  const held = await reserveTask(f.db, winner.context, { taskKey: 'redeem-spend-key-0001', inputHash: 'a'.repeat(64), units: 35 })
  await settleTask(f.db, held.task.id)

  const ledgerBefore = await (
    await commerce(request('credits/ledger', undefined, winner.cookie, `${winner.context.accountId}:0`), envWithRedeem)
  ).json()
  assert.equal(ledgerBefore.summary.available, 65)
  assert.equal(ledgerBefore.summary.totalSpent, 35)

  // Revoke reclaims strictly the 65 unused credits without deducting negative balance.
  const revoked = await revokeRedeemRecord(f.db as never, 'test', rootPrincipal, {
    recordId: winner.body.recordId,
    reason: 'Chargeback test',
  })
  assert.equal(revoked.reclaimedCredits, 65)

  const ledgerAfter = await (
    await commerce(request('credits/ledger', undefined, winner.cookie, `${winner.context.accountId}:0`), envWithRedeem)
  ).json()
  assert.equal(ledgerAfter.summary.available, 0)
  assert.equal(ledgerAfter.summary.totalSpent, 35)

  const history = await (
    await commerce(request('redeem-history', undefined, winner.cookie, `${winner.context.accountId}:0`), envWithRedeem)
  ).json()
  assert.equal(history.items.length, 1)
  assert.equal(history.items[0].status, 'revoked')
})

test('subscription redeem codes extend same SKU, block conflicting SKU without consuming code, and preserve in-use windows on revoke', async () => {
  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'sub-redeem')
  const envWithRedeem = {
    ...f.env,
    COMMERCE_REDEEM_ENABLED: 'true',
    COMMERCE_CATALOG: JSON.stringify({
      defaultProvider: 'stripe',
      products: [
        { sku: 'pro-monthly', kind: 'subscription', amount: 1900, currency: 'USD', units: 200, interval: 'monthly', feature: 'pro', refs: { stripe: 'price_pro' } },
        { sku: 'studio-monthly', kind: 'subscription', amount: 4900, currency: 'USD', units: 600, interval: 'monthly', feature: 'studio', refs: { stripe: 'price_studio' } },
      ],
    }),
  }

  const batch1 = await createRedeemBatch(f.db as never, envWithRedeem, 'test', rootPrincipal, {
    name: 'Pro 30d A',
    kind: 'subscription',
    planSku: 'pro-monthly',
    durationDays: 30,
    totalCodes: 1,
  })
  const batch2 = await createRedeemBatch(f.db as never, envWithRedeem, 'test', rootPrincipal, {
    name: 'Pro 30d B',
    kind: 'subscription',
    planSku: 'pro-monthly',
    durationDays: 30,
    totalCodes: 1,
  })
  const studioBatch = await createRedeemBatch(f.db as never, envWithRedeem, 'test', rootPrincipal, {
    name: 'Studio 30d',
    kind: 'subscription',
    planSku: 'studio-monthly',
    durationDays: 30,
    totalCodes: 1,
  })

  // First Pro redemption activates subscription immediately.
  const firstRes = await commerce(
    request('redeem-code', { code: batch1.codes[0] }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(firstRes.status, 200)
  const firstBody = await firstRes.json()
  assert.equal(firstBody.extended, false)

  // Different SKU is blocked with 409 and code stays available.
  const conflictRes = await commerce(
    request('redeem-code', { code: studioBatch.codes[0] }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(conflictRes.status, 409)
  assert.equal((await conflictRes.json()).error, 'redeem_plan_conflict')
  const stillAvail = f.sqlite.prepare('SELECT status FROM starter_redeem_codes WHERE code = ?').get(studioBatch.codes[0]) as { status: string }
  assert.equal(stillAvail.status, 'available')

  // Second Pro redemption seamlessly extends periodStarts === firstBody.periodExpires.
  const secondRes = await commerce(
    request('redeem-code', { code: batch2.codes[0] }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(secondRes.status, 200)
  const secondBody = await secondRes.json()
  assert.equal(secondBody.extended, true)
  assert.equal(secondBody.periodStarts, firstBody.periodExpires)

  // Consume 10 credits in first period, then revoke first record: in-use window converges cleanly
  // via charge refund trigger (reclaiming unused 190 credits and revoking active feature without torn state).
  const held = await reserveTask(f.db, context, { taskKey: 'sub-redeem-spend-001', inputHash: 'b'.repeat(64), units: 10 })
  await settleTask(f.db, held.task.id)

  const revokeUsed = await revokeRedeemRecord(f.db as never, 'test', rootPrincipal, {
    recordId: firstBody.recordId,
    reason: 'Partial revoke check',
  })
  assert.equal(revokeUsed.stoppedOnInUseWindow, true)
  assert.equal(revokeUsed.revokedWindows, 1)
  assert.equal(revokeUsed.reclaimedCredits, 190)

  const firstRecordRow = f.sqlite
    .prepare('SELECT charge_id AS chargeId, reclaimed_credits AS reclaimedCredits FROM starter_redeem_records WHERE id = ?')
    .get(firstBody.recordId) as { chargeId: string; reclaimedCredits: number }
  assert.equal(firstRecordRow.reclaimedCredits, 190)
  const firstCharge = f.sqlite
    .prepare('SELECT refunded FROM starter_charges WHERE id = ?')
    .get(firstRecordRow.chargeId) as { refunded: number }
  assert.equal(firstCharge.refunded, 1)
  const firstWindow = f.sqlite
    .prepare('SELECT status FROM starter_active_service_windows WHERE charge_id = ?')
    .get(firstRecordRow.chargeId) as { status: string }
  assert.equal(firstWindow.status, 'refunded')

  // Revoke second (unused future) period: active window is revoked cleanly.
  const revokeUnused = await revokeRedeemRecord(f.db as never, 'test', rootPrincipal, {
    recordId: secondBody.recordId,
    reason: 'Unused extension revoke',
  })
  assert.equal(revokeUnused.stoppedOnInUseWindow, false)
  assert.equal(revokeUnused.revokedWindows, 1)
  assert.equal(revokeUnused.reclaimedCredits, 200)

  // After both windows are revoked, subscription feature must no longer be active.
  const entAfter = await (
    await commerce(request('entitlements', undefined, cookie, `${context.accountId}:0`), envWithRedeem)
  ).json()
  assert.deepEqual(entAfter.features, [])

  // Admin operations expose all 7 snake_case redeem operations.
  const redeemIds = commerceAdminOperations.filter(op => op.group === 'redeem').map(op => op.id).sort()
  assert.deepEqual(redeemIds, [
    'redeem.batches.create',
    'redeem.batches.list',
    'redeem.codes.export_csv',
    'redeem.codes.list',
    'redeem.codes.toggle',
    'redeem.records.list',
    'redeem.records.revoke',
  ])
  const exportOp = commerceAdminOperations.find(op => op.id === 'redeem.codes.export_csv')
  assert.equal(exportOp?.http.method, 'POST')
  assert.equal(exportOp?.mode, 'write')
  assert.equal(exportOp?.risk, 'high')
  assert.equal(exportOp?.capability, 'admin.redeem.export')
})

test('redeem enforces verified email, blocks trialing/canceling external subscriptions, and distinguishes disabled vs expired states', async () => {
  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'redeem-guards')
  const envWithRedeem = {
    ...f.env,
    COMMERCE_REDEEM_ENABLED: 'true',
    COMMERCE_CATALOG: JSON.stringify({
      defaultProvider: 'stripe',
      products: [
        { sku: 'pro-monthly', kind: 'subscription', amount: 1900, currency: 'USD', units: 200, interval: 'monthly', feature: 'pro', refs: { stripe: 'price_pro' } },
      ],
    }),
  }

  const batch = await createRedeemBatch(f.db as never, envWithRedeem, 'test', rootPrincipal, {
    name: 'Verified Guard Batch',
    kind: 'credits',
    credits: 50,
    totalCodes: 2,
  })
  // Unverified password account must receive 403 email_unverified.
  f.sqlite.prepare('UPDATE starter_users SET email_verified = 0 WHERE id = ?').run(context.userId)
  const unverifiedRes = await commerce(
    request('redeem-code', { code: batch.codes[0] }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(unverifiedRes.status, 403)
  assert.equal((await unverifiedRes.json()).error, 'email_unverified')
  f.sqlite.prepare('UPDATE starter_users SET email_verified = 1 WHERE id = ?').run(context.userId)

  // Disabled code returns redeem_code_disabled (not redeem_code_used).
  await toggleRedeemCodeStatus(f.db as never, 'test', rootPrincipal, { code: batch.codes[1], enabled: false })
  const disabledRes = await commerce(
    request('redeem-code', { code: batch.codes[1] }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(disabledRes.status, 409)
  assert.equal((await disabledRes.json()).error, 'redeem_code_disabled')

  // Expired batch returns redeem_code_expired.
  f.sqlite.prepare('UPDATE starter_redeem_batches SET code_expires_at = unixepoch() - 60 WHERE batch_no = ?').run(batch.batch.batchNo)
  const expiredRes = await commerce(
    request('redeem-code', { code: batch.codes[0] }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(expiredRes.status, 409)
  assert.equal((await expiredRes.json()).error, 'redeem_code_expired')

  // External trialing subscription (even without active window) blocks subscription redeem with 409.
  const subBatch = await createRedeemBatch(f.db as never, envWithRedeem, 'test', rootPrincipal, {
    name: 'Pro Trial Conflict',
    kind: 'subscription',
    planSku: 'pro-monthly',
    durationDays: 30,
    totalCodes: 1,
  })
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, subscription_ref, subscription_status, created)
       VALUES ('ord-ext-trial', ?, ?, 'rk-ext-trial', 'stripe', 'test', 'pro-monthly', 'price_pro', 'subscription', 200, 1900, 'USD', 'paid', 'sub_trial_1', 'trialing', unixepoch())`,
    )
    .run(context.accountId, context.userId)

  const trialConflict = await commerce(
    request('redeem-code', { code: subBatch.codes[0] }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(trialConflict.status, 409)
  assert.equal((await trialConflict.json()).error, 'redeem_paid_subscription_conflict')
})

test('receipt URLs enforce HTTPS allowlist, persist on webhook settlement, and lazily backfill up to 10 charges', async () => {
  assert.equal(secureReceiptUrl('https://pay.stripe.com/receipts/rcpt_123', 'stripe'), 'https://pay.stripe.com/receipts/rcpt_123')
  assert.equal(secureReceiptUrl('http://pay.stripe.com/receipts/rcpt_123', 'stripe'), null)
  assert.equal(secureReceiptUrl('https://evil.example/phish', 'stripe'), null)
  assert.equal(secureReceiptUrl('https://user:pass@pay.stripe.com/rcpt', 'stripe'), null)

  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'receipt-user')
  f.sqlite
    .prepare(
      `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, created)
       VALUES ('ord-rcpt-1', ?, ?, 'req-rcpt-1', 'stripe', 'test', 'pack', 'price_pack', 'pack', 50, 1000, 'USD', 'open', unixepoch())`,
    )
    .run(context.accountId, context.userId)
  const orderRow = f.sqlite.prepare('SELECT * FROM starter_orders WHERE id = ?').get('ord-rcpt-1') as never
  const proof = await paymentProof(f.env, orderRow)

  await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_rcpt_1', {
    type: 'payment',
    order: { id: 'ord-rcpt-1', proof },
    payment: 'pi_rcpt_1',
    cycle: 'one',
    product: 'price_pack',
    currency: 'USD',
    amount: 1000,
    list: 1000,
    due: 1000,
    receiptUrl: 'https://pay.stripe.com/receipts/payment/rcpt_live_1',
    receiptKind: 'receipt',
  })

  const charges = await (
    await commerce(request('charges?id=ord-rcpt-1', undefined, cookie, `${context.accountId}:0`), f.env)
  ).json()
  assert.equal(charges[0].receiptUrl, 'https://pay.stripe.com/receipts/payment/rcpt_live_1')

  // Seed 12 older charges missing receipt URLs and verify lazy backfill strictly caps at 10.
  for (let i = 0; i < 12; i++) {
    f.sqlite
      .prepare(
        `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units, minor_amount, currency, status, created)
         VALUES (?, ?, ?, ?, 'stripe', 'test', 'pack', 'price_pack', 'pack', 50, 1000, 'USD', 'paid', ?)`,
      )
      .run(`ord-old-${i}`, context.accountId, context.userId, `req-old-${i}`, 1700000000 + i)
    f.sqlite
      .prepare(
        `INSERT INTO starter_charges(id, order_id, provider, environment, payment_ref, cycle_ref, minor_amount, currency, units)
         VALUES (?, ?, 'stripe', 'test', ?, 'one', 1000, 'USD', 50)`,
      )
      .run(`chg-old-${i}`, `ord-old-${i}`, `pi_old_${i}`)
  }

  let fetchCalls = 0
  const mockAdapter: PaymentAdapter = {
    async create() {
      return { id: 'cs_1', url: 'https://checkout.stripe.com/c/1' }
    },
    async read() {
      return { eventId: 'evt' }
    },
    async portal() {
      return 'https://billing.stripe.com/p/1'
    },
    async fetchReceiptUrl(paymentRef) {
      fetchCalls += 1
      return { url: `https://pay.stripe.com/receipts/${paymentRef}`, kind: 'receipt' }
    },
  }

  const backfillRes = await commerce(
    request('charges/receipts', {}, cookie, `${context.accountId}:0`),
    f.env,
    () => ({ stripe: mockAdapter }),
  )
  assert.equal(backfillRes.status, 200)
  const backfillBody = await backfillRes.json()
  assert.equal(backfillBody.checked, 10)
  assert.equal(backfillBody.updated, 10)
  assert.equal(fetchCalls, 10)
})

test('user R2 avatar validates PNG/JPEG/WebP magic bytes, rejects SVG/oversized files, and degrades without MEDIA_BUCKET', async () => {
  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'avatar-user')

  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
  const fakeSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

  const makeUpload = (bytes: Uint8Array) =>
    new Request(`${f.env.COMMERCE_ORIGIN}/api/commerce/profile/avatar`, {
      method: 'POST',
      headers: {
        Origin: f.env.COMMERCE_ORIGIN,
        Cookie: cookie,
        'X-Account-Scope': `${context.accountId}:0`,
        'Content-Type': 'application/octet-stream',
      },
      body: bytes,
    })

  // Without MEDIA_BUCKET -> graceful 503 avatar_storage_unavailable
  const noBucket = await commerce(makeUpload(validPng), f.env)
  assert.equal(noBucket.status, 503)

  const objects = new Map<string, Uint8Array>()
  const fakeBucket = {
    async put(key: string, value: ArrayBuffer | Uint8Array) {
      objects.set(key, value instanceof Uint8Array ? value : new Uint8Array(value))
    },
    async get(key: string) {
      const data = objects.get(key)
      if (!data) return null
      return { body: new ReadableStream({ start(c) { c.enqueue(data); c.close() } }) }
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        objects.delete(k)
      }
    },
  }
  const envWithR2 = { ...f.env, MEDIA_BUCKET: fakeBucket as never }

  // SVG disguised as upload -> rejected 400
  const badSvg = await commerce(makeUpload(fakeSvg), envWithR2)
  assert.equal(badSvg.status, 400)
  assert.equal((await badSvg.json()).error, 'invalid_avatar_format')

  // Valid PNG -> 201 + GET returns PNG bytes + DELETE removes cleanly
  const uploaded = await commerce(makeUpload(validPng), envWithR2)
  assert.equal(uploaded.status, 201)
  const uploadedBody = await uploaded.json()
  assert.match(uploadedBody.avatarUrl, /^\/api\/commerce\/profile\/avatar\?v=\d+$/)

  // Native <img> requests send Cookie only (no X-Account-Scope) and support ETag / If-None-Match 304.
  const fetched = await commerce(
    new Request(`${f.env.COMMERCE_ORIGIN}/api/commerce/profile/avatar`, {
      method: 'GET',
      headers: { Cookie: cookie },
    }),
    envWithR2,
  )
  assert.equal(fetched.status, 200)
  assert.equal(fetched.headers.get('Content-Type'), 'image/png')
  assert.equal(fetched.headers.get('X-Content-Type-Options'), 'nosniff')
  const etag = fetched.headers.get('ETag')
  assert.ok(etag && etag.length > 0, 'avatar GET must emit ETag')
  const returnedBytes = new Uint8Array(await fetched.arrayBuffer())
  assert.deepEqual(returnedBytes, validPng)

  const cached304 = await commerce(
    new Request(`${f.env.COMMERCE_ORIGIN}/api/commerce/profile/avatar`, {
      method: 'GET',
      headers: { Cookie: cookie, 'If-None-Match': etag },
    }),
    envWithR2,
  )
  assert.equal(cached304.status, 304)

  const deleted = await commerce(
    new Request(`${f.env.COMMERCE_ORIGIN}/api/commerce/profile/avatar`, {
      method: 'DELETE',
      headers: {
        Origin: f.env.COMMERCE_ORIGIN,
        Cookie: cookie,
        'X-Account-Scope': `${context.accountId}:0`,
      },
    }),
    envWithR2,
  )
  assert.equal(deleted.status, 200)
  assert.equal(objects.size, 0)
})

test('redeem revoke aligns reclaimedCredits with held tasks, prevents concurrent duplicate audits, and chunks 105+ timeline accountIds', async () => {
  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'redeem-held-race')
  const envWithRedeem = { ...f.env, COMMERCE_REDEEM_ENABLED: 'true' }

  const batch = await createRedeemBatch(f.db as never, envWithRedeem, 'test', rootPrincipal, {
    name: 'Held Credits Batch',
    kind: 'credits',
    credits: 100,
    totalCodes: 1,
    prefix: 'HLD',
  })

  const claimedRes = await commerce(
    request('redeem-code', { code: batch.codes[0] }, cookie, `${context.accountId}:0`),
    envWithRedeem,
  )
  assert.equal(claimedRes.status, 200)
  const claimed = await claimedRes.json()

  // Reserve 30 credits in held state (unsettled -> available=70, held=30, spent=0).
  await reserveTask(f.db, context, { taskKey: 'held-before-revoke-0001', inputHash: 'c'.repeat(64), units: 30 })

  // Concurrent double-revoke: exactly 1 succeeds with reclaimedCredits=100 matching trigger ledger, 1 rejects with 409, and strictly 1 audit row is written.
  const settled = await Promise.allSettled([
    revokeRedeemRecord(f.db as never, 'test', rootPrincipal, { recordId: claimed.recordId, reason: 'Race A' }),
    revokeRedeemRecord(f.db as never, 'test', rootPrincipal, { recordId: claimed.recordId, reason: 'Race B' }),
  ])
  const fulfilled = settled.filter(r => r.status === 'fulfilled')
  const rejected = settled.filter(r => r.status === 'rejected')
  assert.equal(fulfilled.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal((fulfilled[0] as PromiseFulfilledResult<{ reclaimedCredits: number }>).value.reclaimedCredits, 100)
  assert.equal((rejected[0] as PromiseRejectedResult).reason.status, 409)

  const recordRow = f.sqlite
    .prepare('SELECT reclaimed_credits AS reclaimedCredits, charge_id AS chargeId FROM starter_redeem_records WHERE id = ?')
    .get(claimed.recordId) as { reclaimedCredits: number; chargeId: string }
  const ledgerRow = f.sqlite
    .prepare("SELECT units FROM starter_credit_ledger WHERE batch_id = ? AND action = 'reclaim'")
    .get(recordRow.chargeId) as { units: number }
  assert.equal(recordRow.reclaimedCredits, 100)
  assert.equal(ledgerRow.units, 100)

  const auditCount = f.sqlite
    .prepare("SELECT COUNT(*) AS cnt FROM starter_admin_audit WHERE action = 'redeem_record_revoke' AND target_id = ?")
    .get(claimed.recordId) as { cnt: number }
  assert.equal(auditCount.cnt, 1, 'concurrent double-revoke must never write duplicate audit rows')

  // Timeline provider safely chunks 105 accountIds without exceeding D1 100-parameter limit.
  let maxBoundParams = 0
  const instrumentedDb = {
    prepare(query: string) {
      const prepared = f.db.prepare(query)
      return {
        bind(...values: unknown[]) {
          maxBoundParams = Math.max(maxBoundParams, values.length)
          assert.ok(values.length <= 100, `SQL exceeded D1 100-param limit: ${values.length}`)
          return prepared.bind(...(values as never[]))
        },
      }
    },
  }
  const manyAccountIds = [context.accountId, ...Array.from({ length: 104 }, (_, i) => `acct-extra-${i}`)]
  const timelineEvents = await redeemTimelineProvider.fetchEvents(
    { userId: context.userId, accountIds: manyAccountIds, limit: 20 },
    { COMMERCE_DB: instrumentedDb },
  )
  assert.ok(maxBoundParams <= D1_SAFE_PARAM_BUDGET, `expected <=${D1_SAFE_PARAM_BUDGET} params, got ${maxBoundParams}`)
  assert.equal(timelineEvents.length, 2, 'should include both applied and revoked timeline events')
})

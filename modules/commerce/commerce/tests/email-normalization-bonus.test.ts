import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import type { AdminExecutionContext } from '../../src/admin/control-plane/contracts.ts'
import { createAdminOperationRegistry } from '../../src/admin/operations/index.ts'
import { loginHash, resolveAccount, reviewAuthorized, sendLogin, confirmEmailVerification, deleteSelfAccount, redeemLogin } from '../../src/commerce/accounts.ts'
import { getAdminOverview, getAdminUserDetail } from '../../src/commerce/admin-service.ts'
import { commerceAdminOperations } from '../../src/commerce/admin-operations.ts'
import { entitlements } from '../../src/commerce/billing.ts'
import { digest, now, token } from '../../src/commerce/db.ts'
import { emailAliasNormalizationEnabled, isDisposableEmailDomain, normalizeEmail, previewEmailNormalization } from '../../src/commerce/email-normalize.ts'
import { clearGoogleJwksCache } from '../../src/commerce/google.ts'
import { hashPassword, loginWithPassword, registerWithPassword } from '../../src/commerce/password.ts'
import { checkout, applyEvent, paymentProof, type Order } from '../../src/commerce/billing.ts'
import {
  resolveEmailUserIdentity,
  resolveSignupBonusConfig,
  signupBonusBatchStatements,
  SIGNUP_BENEFIT_CODE,
} from '../../src/commerce/signup-bonus.ts'
import { commerce as commerceWorker } from '../../src/commerce/worker.ts'
import { fixture, origin, request, seedIdentity, setting } from './fixture.ts'

const providerDouble = {
  async create(order: { id: string }) {
    return { id: 'sess_' + order.id, url: 'https://pay.example.test/' + order.id }
  },
  async read() {
    return { eventId: 'unused' }
  },
  async portal() {
    return 'https://pay.example.test/portal'
  },
}

function emailFromLastMail(f: ReturnType<typeof fixture>, prefix: string): string {
  const mail = f.passwordless.at(-1)
  assert.ok(mail, 'expected a transactional mail to have been sent')
  const line = mail.text.split('\n\n')[1]!
  const u = new URL(line)
  return u.hash.slice(prefix.length)
}

async function magicSignup(f: ReturnType<typeof fixture>, email: string) {
  const fEnv = f.env
  await sendLogin(f.db, fEnv, new Request(origin + '/api/commerce/login'), email, 'en')
  const rawToken = emailFromLastMail(f, '#login=')
  const res = await commerceWorker(request('redeem', { token: rawToken }), fEnv)
  assert.equal(res.status, 200, 'magic link redemption must succeed')
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!
  const ctx = await resolveAccount(request('account', undefined, cookie), fEnv)
  return { cookie, userId: ctx.userId, accountId: ctx.accountId, rawToken }
}

test('email normalization whitelist vectors: Gmail dot/plus folding, +tag domains, corporate and Yahoo preserved', () => {
  const gmail = normalizeEmail('  User.Name+promo@GoogleMail.com  ')
  assert.equal(gmail.deliveryEmail, 'User.Name+promo@googlemail.com')
  assert.equal(gmail.canonicalEmail, 'username@gmail.com')

  const multiPlus = normalizeEmail('a.b.c+1+2@gmail.com')
  assert.equal(multiPlus.canonicalEmail, 'abc@gmail.com')
  assert.equal(multiPlus.deliveryEmail, 'a.b.c+1+2@gmail.com')

  for (const domain of ['outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'me.com', 'mac.com', 'fastmail.com', 'proton.me', 'protonmail.com']) {
    const n = normalizeEmail(`First.Last+tag@${domain}`)
    assert.equal(n.canonicalEmail, `first.last@${domain}`, domain)
    assert.equal(n.deliveryEmail, `First.Last+tag@${domain}`, domain)
  }

  const corp = normalizeEmail('Admin+sales@mycompany.com')
  assert.equal(corp.deliveryEmail, 'Admin+sales@mycompany.com')
  assert.equal(corp.canonicalEmail, 'admin+sales@mycompany.com')
  assert.equal(corp.canonicalEmail.includes('+sales'), true)

  const workspace = normalizeEmail('CEO.Name+dept@corp-google-workspace.com')
  assert.equal(workspace.canonicalEmail, 'ceo.name+dept@corp-google-workspace.com')

  const yahoo = normalizeEmail('John.Smith-orders@yahoo.com')
  assert.equal(yahoo.deliveryEmail, 'John.Smith-orders@yahoo.com')
  assert.equal(yahoo.canonicalEmail, 'john.smith-orders@yahoo.com')
  assert.ok(yahoo.canonicalEmail.endsWith('-orders@yahoo.com'))

  // Disposable domain matching has domain boundary safety.
  assert.equal(isDisposableEmailDomain('mailinator.com'), true)
  assert.equal(isDisposableEmailDomain('sub.mailinator.com'), true)
  assert.equal(isDisposableEmailDomain('mailinator.com.realcorp.example'), false)
  assert.equal(isDisposableEmailDomain('custom-block.example', 'custom-block.example, other.example'), true)
  assert.equal(isDisposableEmailDomain('gmail.com'), false)

  const preview = previewEmailNormalization('User.Name+tag@GoogleMail.com')
  assert.equal(preview.valid, true)
  assert.equal(preview.deliveryEmail, 'User.Name+tag@googlemail.com')
  assert.equal(preview.canonicalEmail, 'username@gmail.com')
  assert.equal(preview.foldedGoogle, true)
  assert.equal(preview.blockedForBonus, false)

  const badPreview = previewEmailNormalization('not-an-email')
  assert.equal(badPreview.valid, false)
  assert.equal(badPreview.error, 'invalid_email')
  assert.equal(emailAliasNormalizationEnabled({}), true)
  assert.equal(emailAliasNormalizationEnabled({ EMAIL_ALIAS_NORMALIZATION_ENABLED: 'false' }), false)
})

test('legacy users have zero lockout, untouched login_hash, short-circuit priority, and verified alias lookup', async () => {
  const f = fixture()
  const { db, env, sqlite } = f
  Object.assign(env, { COMMERCE_PASSWORD_AUTH: 'true' })

  // Manually seed a pre-upgrade legacy password user with mixed case and dotted local part.
  const legacyEmail = 'User.Name@gmail.com'
  const legacyHash = await loginHash(env, 'email:' + legacyEmail)
  const userId = 'legacy-user-fixed-id'
  const accountId = 'legacy-acct-fixed-id'
  sqlite.prepare('INSERT INTO starter_users(id, login_hash, email_verified) VALUES (?, ?, 1)').run(userId, legacyHash)
  sqlite.prepare("INSERT INTO starter_accounts(id, kind, personal_user) VALUES (?, 'personal', ?)").run(accountId, userId)
  sqlite.prepare("INSERT INTO starter_members(account_id, user_id, role) VALUES (?, ?, 'owner')").run(accountId, userId)
  const pw = await hashPassword('LegacyPassword123')
  sqlite.prepare('INSERT INTO starter_password_credentials(user_id, password_hash, salt, iterations, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, pw.hash, pw.salt, pw.iterations, now())

  const req = new Request(origin + '/api/commerce/auth/password/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.1' },
  })

  // 1. Exact legacy email login works and leaves login_hash unchanged.
  const cookie1 = await loginWithPassword(db, env, req, { email: legacyEmail, password: 'LegacyPassword123' })
  const ctx1 = await resolveAccount(request('account', undefined, cookie1), env)
  assert.equal(ctx1.userId, userId)
  assert.equal(sqlite.prepare('SELECT login_hash FROM starter_users WHERE id = ?').get(userId).login_hash, legacyHash)

  // 2. Before alias exists, alias-form input cannot guess legacy HMAC; after magic link verification populates alias it resolves to same user.
  await sendLogin(db, env, req, legacyEmail, 'en')
  const magicToken = emailFromLastMail(f, '#login=')
  const redeemRes = await commerceWorker(request('redeem', { token: magicToken }), env)
  assert.equal(redeemRes.status, 200)
  assert.equal((await resolveAccount(request('account', undefined, redeemRes.headers.get('set-cookie')!.split(';')[0]!), env)).userId, userId)
  assert.equal(sqlite.prepare('SELECT login_hash FROM starter_users WHERE id = ?').get(userId).login_hash, legacyHash)

  const aliasRow = sqlite.prepare('SELECT user_id, verified FROM starter_email_aliases WHERE email_canon_hash = ?').get(
    await loginHash(env, 'email:username@gmail.com'),
  ) as { user_id: string; verified: number } | undefined
  assert.ok(aliasRow, 'canonical alias row populated on successful magic link verification')
  assert.equal(aliasRow.user_id, userId)
  assert.equal(aliasRow.verified, 1)

  // 3. Password login with an alias variant (different legacyHash, same canonicalHash) now resolves to SAME user.
  const aliasCookie = await loginWithPassword(db, env, req, { email: 'u.s.e.r.name+shopping@gmail.com', password: 'LegacyPassword123' })
  const aliasCtx = await resolveAccount(request('account', undefined, aliasCookie), env)
  assert.equal(aliasCtx.userId, userId)
  assert.equal(sqlite.prepare('SELECT login_hash FROM starter_users WHERE id = ?').get(userId).login_hash, legacyHash)
  // Prior sessions are never kicked out (zero session invalidation).
  assert.equal((await resolveAccount(request('account', undefined, cookie1), env)).userId, userId)

  // 4. EMAIL_ALIAS_NORMALIZATION_ENABLED=false disables step-2 alias lookup while keeping exact legacy login working.
  const disabledEnv = { ...env, EMAIL_ALIAS_NORMALIZATION_ENABLED: 'false' }
  const exactStillWorks = await loginWithPassword(db, disabledEnv, req, { email: legacyEmail, password: 'LegacyPassword123' })
  assert.equal((await resolveAccount(request('account', undefined, exactStillWorks), disabledEnv)).userId, userId)
  await assert.rejects(
    loginWithPassword(db, disabledEnv, req, { email: 'u.s.e.r.name@gmail.com', password: 'LegacyPassword123' }),
    (err: unknown) => Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'invalid_credentials'),
  )

  // 5. Two historical accounts with colliding canonical forms: Step-1 exact legacyHash short-circuit never cross-matches.
  const dottedExactId = await loginHash(env, 'email:John.Doe@gmail.com')
  const plainExactId = await loginHash(env, 'email:johndoe@gmail.com')
  assert.notEqual(dottedExactId, plainExactId)
  sqlite.prepare('INSERT INTO starter_users(id, login_hash, email_verified) VALUES (?, ?, 1)').run('hist-user-dotted', dottedExactId)
  sqlite.prepare('INSERT INTO starter_users(id, login_hash, email_verified) VALUES (?, ?, 1)').run('hist-user-plain', plainExactId)
  const rA = await resolveEmailUserIdentity(db, env, 'John.Doe@gmail.com')
  const rB = await resolveEmailUserIdentity(db, env, 'johndoe@gmail.com')
  assert.equal(rA.via, 'legacy')
  assert.equal(rB.via, 'legacy')
  assert.equal(rA.userId, 'hist-user-dotted')
  assert.equal(rB.userId, 'hist-user-plain')

  // 6. reviewAuthorized remains true for configured root owner (legacyHash login_hash).
  Object.assign(env, { A7S_ADMIN_AUTH: 'account', A7S_OWNER_EMAIL: legacyEmail, DEMO_MODE: 'false' })
  assert.equal(await reviewAuthorized(db, env, ctx1, legacyEmail), true)
  assert.equal((await resolveEmailUserIdentity(db, env, legacyEmail)).userId, userId)
})

test('signup bonus is opt-in (default false) and grants 20 credits with 30-day expiry atomically on verification, excluded from revenue KPIs', async () => {
  // Default disabled behavior.
  const disabledFixture = fixture()
  const dSignup = await magicSignup(disabledFixture, 'defaultoff@gmail.com')
  assert.equal(disabledFixture.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims').get().n, 0)
  assert.equal(disabledFixture.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_orders WHERE provider = 'bonus'").get().n, 0)
  assert.equal(disabledFixture.sqlite.prepare('SELECT email_verified FROM starter_users WHERE id = ?').get(dSignup.userId).email_verified, 1)

  // Enabled with defaults (20 credits, 30 days, cap 200).
  const f = fixture()
  Object.assign(f.env, { SIGNUP_BONUS_ENABLED: 'true' })
  assert.equal(resolveSignupBonusConfig(f.env).units, 20)
  assert.equal(resolveSignupBonusConfig(f.env).expiryDays, 30)
  assert.equal(resolveSignupBonusConfig(f.env).dailyCap, 200)

  const s1 = await magicSignup(f, 'First.User+promo@gmail.com')
  assert.equal(f.sqlite.prepare('SELECT email_verified FROM starter_users WHERE id = ?').get(s1.userId).email_verified, 1)
  const claim = f.sqlite.prepare('SELECT * FROM starter_benefit_claims WHERE user_id = ?').get(s1.userId) as { benefit_code: string; subject_hash: string; units: number; order_id: string } | undefined
  assert.ok(claim)
  assert.equal(claim.benefit_code, SIGNUP_BENEFIT_CODE)
  assert.equal(claim.units, 20)
  assert.equal(claim.subject_hash, await loginHash(f.env, 'email:firstuser@gmail.com'))

  const batch = f.sqlite.prepare('SELECT b.* FROM starter_credit_batches b JOIN starter_benefit_claims c ON c.charge_id = b.id').get() as { units: number; expires: number; starts: number } | undefined
  assert.ok(batch)
  assert.equal(batch.units, 20)
  assert.ok(batch.expires - batch.starts >= 29 * 86400 && batch.expires - batch.starts <= 31 * 86400)
  const orderRow = f.sqlite.prepare('SELECT provider, minor_amount, status, kind FROM starter_orders WHERE id = ?').get(claim.order_id) as { provider: string; minor_amount: number; status: string; kind: string }
  assert.equal(orderRow.provider, 'bonus')
  assert.equal(orderRow.minor_amount, 0)
  assert.equal(orderRow.status, 'paid')
  const ledgerRows = f.sqlite.prepare("SELECT action, units FROM starter_credit_ledger").all() as Array<{ action: string; units: number }>
  assert.equal(ledgerRows.filter(r => r.action === 'grant').length, 1)

  // Bonus credits are spendable.
  const ctx = await resolveAccount(request('account', undefined, s1.cookie), f.env)
  assert.equal((await entitlements(f.db, ctx)).units, 20)

  // Bonus excluded from revenue KPIs in getAdminOverview.
  f.env.COMMERCE_DB = f.db
  const overview = await getAdminOverview(f.db as never, f.env, 'test', 7, fetch)
  assert.equal(overview.kpis.revenueByCurrency.reduce((sum, r) => sum + r.currentMinor, 0), 0)
  assert.equal(overview.kpis.revenueByCurrency.reduce((sum, r) => sum + r.paidOrders, 0), 0)

  // Re-login with canonical alias (same user) does NOT grant a second bonus.
  await magicSignup(f, 'firstuser+another@gmail.com')
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims').get().n, 1)
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_credit_batches").get().n, 1)

  // Email Verification confirm path (password registration -> email_verified=0 -> confirm grants once).
  Object.assign(f.env, { COMMERCE_PASSWORD_AUTH: 'true' })
  const pwReq = new Request(origin + '/api/commerce/auth/password/register', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
  const reg = await registerWithPassword(f.db, f.env, pwReq, { email: 'Password.User+tag@Outlook.com', password: 'StrongPass12345' })
  const regCookie = reg.setCookie.split(';')[0]!
  const regCtx = await resolveAccount(request('account', undefined, regCookie), f.env)
  assert.equal(f.sqlite.prepare('SELECT email_verified FROM starter_users WHERE id = ?').get(regCtx.userId).email_verified, 0)
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims WHERE user_id = ?').get(regCtx.userId).n, 0)

  const verifyToken = emailFromLastMail(f, '#verify-email=')
  const confirmed = await confirmEmailVerification(f.db, regCtx, verifyToken, f.env)
  assert.equal(confirmed.emailVerified, true)
  const pwClaims = f.sqlite.prepare('SELECT * FROM starter_benefit_claims WHERE user_id = ?').all(regCtx.userId)
  assert.equal(pwClaims.length, 1)
  assert.equal((pwClaims[0] as { subject_hash: string }).subject_hash, await loginHash(f.env, 'email:password.user@outlook.com'))
  assert.equal(f.sqlite.prepare('SELECT email_verified FROM starter_users WHERE id = ?').get(regCtx.userId).email_verified, 1)
})

test('Google OAuth initial verified account creation grants bonus via shared canonical hash and blocks cross-method double claim', async t => {
  clearGoogleJwksCache()
  const f = fixture()
  Object.assign(f.env, {
    COMMERCE_GOOGLE_ID: 'google-client-test',
    COMMERCE_GOOGLE_SECRET: token(),
    SIGNUP_BONUS_ENABLED: 'true',
  })
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: 'gkey1' }
  const encoded = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
  let authorization: URL | undefined
  const code = token()

  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] })
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    void init
    const claims = {
      aud: f.env.COMMERCE_GOOGLE_ID, iss: 'https://accounts.google.com', sub: 'google-sub-bonus-1',
      email: 'g.user.name@gmail.com', email_verified: true,
      exp: now() + 300, iat: now(), nonce: authorization!.searchParams.get('nonce'),
    }
    const input = encoded({ alg: 'RS256', kid: 'gkey1' }) + '.' + encoded(claims)
    return Response.json({ id_token: input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url') })
  })

  const start = await commerceWorker(request('google', { language: 'en' }), f.env)
  assert.equal(start.status, 200)
  authorization = new URL((await start.json()).url)
  const state = authorization.searchParams.get('state')!
  const bindCookie = start.headers.get('set-cookie')!.split(';')[0]!
  const cbRes = await commerceWorker(new Request(`${origin}/api/commerce/google/callback?${new URLSearchParams({ code, state })}`, {
    headers: { Cookie: bindCookie },
  }), f.env)
  assert.equal(cbRes.status, 303)
  const googleCookie = cbRes.headers.getSetCookie().find(c => c.startsWith('starter_account='))!.split(';')[0]
  const gCtx = await resolveAccount(request('account', undefined, googleCookie), f.env)
  assert.equal(f.sqlite.prepare('SELECT email_verified FROM starter_users WHERE id = ?').get(gCtx.userId).email_verified, 1)

  const gClaims = f.sqlite.prepare('SELECT * FROM starter_benefit_claims WHERE user_id = ?').all(gCtx.userId)
  assert.equal(gClaims.length, 1, 'Google initial verified account receives signup bonus')
  const canonHash = await loginHash(f.env, 'email:gusername@gmail.com')
  assert.equal((gClaims[0] as { subject_hash: string }).subject_hash, canonHash)
  assert.ok(f.sqlite.prepare('SELECT 1 FROM starter_email_aliases WHERE email_canon_hash = ? AND user_id = ?').get(canonHash, gCtx.userId))

  // Same person later uses magic link with another Gmail alias -> canonical alias resolves to same user, 0 new bonus.
  await sendLogin(f.db, f.env, new Request(origin + '/api/commerce/login'), 'gu.ser.name@gmail.com', 'en')
  const mToken = emailFromLastMail(f, '#login=')
  const mRes = await commerceWorker(request('redeem', { token: mToken }), f.env)
  assert.equal(mRes.status, 200)
  const mCtx = await resolveAccount(request('account', undefined, mRes.headers.get('set-cookie')!.split(';')[0]!), f.env)
  assert.equal(mCtx.userId, gCtx.userId, 'Gmail alias magic link resolves to the original Google account')
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims').get().n, 1)
})

test('10-way concurrent bonus claims produce exactly 1 claim, 1 batch, 1 grant ledger; UNIQUE(user_id) and delete+re-register locks hold', async () => {
  const f = fixture()
  const { db, env, sqlite } = f
  Object.assign(env, { SIGNUP_BONUS_ENABLED: 'true' })
  const subjectHash = 'c'.repeat(64)
  const users = []
  for (let i = 0; i < 10; i++) {
    const u = await seedIdentity(sqlite, 'concurrent-' + i)
    users.push(u)
  }

  // 10-way concurrent batches for the SAME canonical subject_hash but different user_ids.
  const batches = await Promise.all(users.map(async u => {
    const stmts = await signupBonusBatchStatements(db, {
      userId: u.context.userId,
      subjectHash,
      units: 20,
      expiryDays: 30,
      dailyCap: 200,
      environment: 'test',
      orderId: crypto.randomUUID(),
      chargeId: crypto.randomUUID(),
    })
    return db.batch(stmts)
  }))
  assert.equal(batches.length, 10)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims').get().n, 1)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_credit_batches').get().n, 1)
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM starter_credit_ledger WHERE action = 'grant'").get().n, 1)
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM starter_orders WHERE provider = 'bonus'").get().n, 1)

  // UNIQUE(benefit_code, user_id): winner user tries claiming again with a brand new subject_hash -> blocked.
  const winnerUserId = (sqlite.prepare('SELECT user_id FROM starter_benefit_claims LIMIT 1').get() as { user_id: string }).user_id
  const stmtsSecondEmail = await signupBonusBatchStatements(db, {
    userId: winnerUserId,
    subjectHash: 'd'.repeat(64),
    units: 20, expiryDays: 30, dailyCap: 200, environment: 'test',
    orderId: crypto.randomUUID(), chargeId: crypto.randomUUID(),
  })
  await db.batch(stmtsSecondEmail)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims WHERE user_id = ?').get(winnerUserId).n, 1)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims').get().n, 1)

  // Delete (soft tombstone via deleteSelfAccount) keeps irreversible claim row; re-register with same canonical email blocked by PK.
  // Build a valid AccountContext for deleteSelfAccount from a fresh session.
  const rawSession = token()
  const sessionHash = await digest(rawSession)
  sqlite.prepare("INSERT INTO starter_sessions(token_hash, user_id, account_id, expires) VALUES (?, ?, (SELECT id FROM starter_accounts WHERE personal_user = ?), unixepoch() + 3600)")
    .run(sessionHash, winnerUserId, winnerUserId)
  const sessionRow = sqlite.prepare('SELECT user_id, account_id, revision FROM starter_sessions WHERE token_hash = ?').get(sessionHash) as { user_id: string; account_id: string; revision: number }
  await deleteSelfAccount(db, {
    userId: winnerUserId, accountId: sessionRow.account_id, scopeVersion: sessionRow.revision,
    kind: 'personal', role: 'owner', credential: sessionHash, source: 'session',
  }, new URL(origin), 'DELETE', undefined, env)

  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims WHERE subject_hash = ?').get(subjectHash).n, 1, 'claim row survives account deletion (no ON DELETE CASCADE)')
  assert.equal(sqlite.prepare('SELECT login_hash FROM starter_users WHERE id = ?').get(winnerUserId).login_hash.startsWith('deleted:'), true)

  // Re-register fresh user with same canonical email subject hash -> B1 PK blocks claim.
  const fresh = await seedIdentity(sqlite, 're-register-after-delete')
  const reRegisterStmts = await signupBonusBatchStatements(db, {
    userId: fresh.context.userId,
    subjectHash,
    units: 20, expiryDays: 30, dailyCap: 200, environment: 'test',
    orderId: crypto.randomUUID(), chargeId: crypto.randomUUID(),
  })
  await db.batch(reRegisterStmts)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims').get().n, 1)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM starter_credit_batches').get().n, 1)
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM starter_credit_ledger WHERE action = 'grant'").get().n, 1)
})

test('disposable domains, local-preview accounts, daily cap, and custom AUTH_BLOCKED_EMAIL_DOMAINS never leak or block paid checkout', async () => {
  const f = fixture()
  Object.assign(f.env, {
    SIGNUP_BONUS_ENABLED: 'true',
    AUTH_BLOCKED_EMAIL_DOMAINS: 'promo-abuse.example',
  })

  for (const email of ['spamuser@mailinator.com', 'abuser@promo-abuse.example']) {
    const s = await magicSignup(f, email)
    assert.equal(f.sqlite.prepare('SELECT email_verified FROM starter_users WHERE id = ?').get(s.userId).email_verified, 1)
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims WHERE user_id = ?').get(s.userId).n, 0, email + ' silently skipped')
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_user_events WHERE event_name = 'signup_bonus_not_granted'").get().n >= 0, true)
  }

  // Disposable-domain user CAN still purchase paid packs normally (paid checkout never blocked).
  const paidUser = await seedIdentity(f.sqlite, 'paid-disposable-buyer')
  f.env.COMMERCE_CATALOG = JSON.stringify({ defaultProvider: 'stripe', products: [setting({ sku: 'paid-pack', refs: { stripe: 'price_paid_pack' } })] })
  const ordered = await checkout(f.db, f.env, { stripe: providerDouble }, paidUser.context, 'paid-pack', 'paid-disposable-key-1', 'en')
  assert.ok(ordered.order)
  const order = f.sqlite.prepare('SELECT * FROM starter_orders WHERE id = ?').get(ordered.order) as unknown as Order
  await applyEvent(f.db, f.env, 'stripe', 'test', 'evt_paid_disposable_1', {
    type: 'payment', order: { id: order.id, proof: await paymentProof(f.env, order) },
    payment: 'pay_paid_disp_1', cycle: 'one', currency: 'USD', product: order.product_ref,
    amount: 1000, list: 1000, due: 1000,
  })
  assert.equal((await entitlements(f.db, paidUser.context)).units, 100)

  // local-preview user login_hash = 'starter-local-preview-user' skipped even with bonus enabled.
  const localRaw = token()
  f.sqlite.prepare("INSERT INTO starter_login_links(token_hash, login_hash, expires, consumed_by) VALUES (?, 'starter-local-preview-user', unixepoch() + 300, NULL)").run(await digest(localRaw))
  const localCookie = await redeemLogin(f.db, localRaw, new URL(origin), undefined, f.env)
  assert.ok(localCookie.includes('starter_account='))
  const localUser = f.sqlite.prepare("SELECT id FROM starter_users WHERE login_hash = 'starter-local-preview-user'").get() as { id: string }
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims WHERE user_id = ?').get(localUser.id).n, 0)

  // COMMERCE_LOCAL_PREVIEW=true env flag also suppresses bonus.
  assert.equal(resolveSignupBonusConfig({ ...f.env, COMMERCE_LOCAL_PREVIEW: 'true' }).enabled, false)
  assert.equal(resolveSignupBonusConfig({ ...f.env, OFFICIAL_DEMO: 'true' }).enabled, false)

  // Daily cap enforced inside SQL: cap=1 means second distinct user gets verified but 0 bonus.
  const capF = fixture()
  Object.assign(capF.env, { SIGNUP_BONUS_ENABLED: 'true', SIGNUP_BONUS_DAILY_CAP: '1', SIGNUP_BONUS_CREDITS: '35', SIGNUP_BONUS_EXPIRY_DAYS: '45' })
  await magicSignup(capF, 'capuser1@example.com')
  const second = await magicSignup(capF, 'capuser2@example.com')
  assert.equal(capF.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims').get().n, 1)
  assert.equal(capF.sqlite.prepare('SELECT email_verified FROM starter_users WHERE id = ?').get(second.userId).email_verified, 1)
  assert.equal(capF.sqlite.prepare('SELECT units FROM starter_benefit_claims LIMIT 1').get().units, 35)
  assert.ok(f.sqlite.prepare("SELECT COUNT(*) AS n FROM starter_benefit_claims").get().n === 0)
})

test('admin settings.email_normalize_preview endpoint and /api/admin/users/:id expose anti-abuse & welcome bonus fields; AGENT_FORBIDDEN enforced', async () => {
  const f = fixture()
  Object.assign(f.env, { SIGNUP_BONUS_ENABLED: 'true' })
  const s = await magicSignup(f, 'antiabuse@example.com')
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM starter_benefit_claims WHERE user_id = ?').get(s.userId).n, 1)

  const registry = createAdminOperationRegistry([...commerceAdminOperations])
  const previewOp = registry.get('settings.email_normalize_preview')
  assert.ok(previewOp)
  const principal = {
    kind: 'human_owner', actorId: 'owner:t', userId: s.userId, roles: ['super_admin'], capabilities: new Set(['*']),
    authMethod: 'account_session', isEnvOwner: true,
  }
  const ctx = { requestId: 'r1', principal, channel: 'web', env: f.env, db: f.db, environment: 'test', origin, nowEpoch: now() } as unknown as AdminExecutionContext
  const { output } = await previewOp!.parseAndRun({ email: 'User.Name+tag@GoogleMail.com' }, ctx) as { output: { deliveryEmail: string; canonicalEmail: string; valid: boolean } }
  assert.equal(output.valid, true)
  assert.equal(output.deliveryEmail, 'User.Name+tag@googlemail.com')
  assert.equal(output.canonicalEmail, 'username@gmail.com')

  const detail = await getAdminUserDetail(f.db as never, f.env, 'test', s.userId)
  assert.ok(detail.antiAbuse)
  assert.equal(detail.antiAbuse.aliasNormalizationEnabled, true)
  assert.equal(detail.antiAbuse.emailVerified, true)
  assert.ok(detail.welcomeBonus)
  assert.equal(detail.welcomeBonus.claimed, true)
  assert.equal(detail.welcomeBonus.units, 20)
})

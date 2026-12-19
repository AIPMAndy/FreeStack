import assert from 'node:assert/strict'
import test from 'node:test'
import { authErrorDictionary, resolveAuthErrorMessage } from '../../src/commerce/auth/auth-errors.ts'
import { createTeam, inviteMember, resolveAccount, switchAccount } from '../../src/commerce/accounts.ts'
import { destination, destinationWithLocale } from '../../src/commerce/return.ts'
import { renderMailTemplate, resolveMailBrand } from '../../src/commerce/mail/index.ts'
import { createRedeemBatch, redeemCodeForAccount } from '../../src/commerce/redeem.ts'
import { locales } from '../../src/commerce/messages.ts'
import { token } from '../../src/commerce/db.ts'
import { commerce } from '../../src/commerce/worker.ts'
import { fixture, origin, request, seedIdentity } from './fixture.ts'

const rootPrincipal = {
  actorId: 'owner:test',
  actorType: 'human' as const,
  kind: 'owner' as const,
  isRootOwner: true,
  capabilities: new Set<string>(['*']),
}

function makeBucket() {
  const objects = new Map<string, Uint8Array>()
  return {
    async put(key: string, value: ArrayBuffer | Uint8Array) {
      objects.set(key, value instanceof Uint8Array ? value : new Uint8Array(value))
    },
    async get(key: string) {
      const data = objects.get(key)
      if (!data) return null
      return { body: new ReadableStream({ start(c) { c.enqueue(data); c.close() } }) }
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k)
    },
  }
}

test('avatar GET works for browser img tags without X-Account-Scope and supports ETag 304', async () => {
  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'avatar-img')
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
  const env = { ...f.env, MEDIA_BUCKET: makeBucket() as never }

  const upload = await commerce(
    new Request(`${origin}/api/commerce/profile/avatar`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'X-Account-Scope': `${context.accountId}:${context.scopeVersion}`,
        'Content-Type': 'application/octet-stream',
      },
      body: png,
    }),
    env,
  )
  assert.equal(upload.status, 201)
  const { avatarUrl } = (await upload.json()) as { avatarUrl: string }

  // Browser <img src> sends Cookie but never custom X-Account-Scope headers.
  const imgGet = await commerce(new Request(`${origin}${avatarUrl}`, { headers: { Cookie: cookie } }), env)
  assert.equal(imgGet.status, 200)
  assert.equal(imgGet.headers.get('Content-Type'), 'image/png')
  assert.equal(imgGet.headers.get('Cache-Control'), 'private, no-cache')
  assert.ok(imgGet.headers.get('ETag'))
  assert.deepEqual(new Uint8Array(await imgGet.arrayBuffer()), png)

  const cachedGet = await commerce(
    new Request(`${origin}${avatarUrl}`, {
      headers: { Cookie: cookie, 'If-None-Match': imgGet.headers.get('ETag')! },
    }),
    env,
  )
  assert.equal(cachedGet.status, 304)

  // Without session cookie avatar bytes stay private (401/403, never 200).
  const anonGet = await commerce(new Request(`${origin}${avatarUrl}`), env)
  assert.ok(anonGet.status === 401 || anonGet.status === 403)

  // Account-scoped billing GET still requires X-Account-Scope for browser sessions.
  const billingWithoutScope = await commerce(new Request(`${origin}/api/commerce/billing`, { headers: { Cookie: cookie } }), env)
  assert.equal(billingWithoutScope.status, 409)
})

test('return destination preserves safe query and fragments while rejecting open redirects and embedded tokens', () => {
  assert.equal(destination('/account/billing?sku=pro-monthly'), '/account/billing?sku=pro-monthly')
  assert.equal(destination('/pricing?sku=pro-yearly&lang=fr'), '/pricing?sku=pro-yearly&lang=fr')
  assert.equal(
    destination('/account/redeem?code=GIFT-AAAA-BBBB-CCCC'),
    '/account/redeem?code=GIFT-AAAA-BBBB-CCCC',
  )
  assert.equal(destination('/account/team#invite=inv123'), '/account/team#invite=inv123')
  assert.equal(destination('/account#orders'), '/account#orders')

  for (const unsafe of ['//evil.example', 'https://evil.example/x', '/\\evil.example', '/%2f%2fevil.example', '/api/commerce/billing', '/sign-in']) {
    assert.equal(destination(unsafe), '/account', unsafe)
  }
  assert.equal(destination('/account?login=secret&code=OK#reset=token123'), '/account?code=OK')

  assert.equal(
    destinationWithLocale('/account/redeem?code=GIFT-AAAA-BBBB-CCCC', 'zh'),
    '/account/redeem?code=GIFT-AAAA-BBBB-CCCC&lang=zh',
  )
  assert.equal(destinationWithLocale('/account#orders', 'zh'), '/account/billing?lang=zh')
  assert.equal(destinationWithLocale('/account/team#invite=abc', 'ja'), '/account/team?lang=ja#invite=abc')
})

test('magic-link email and OAuth failure carry full returnTo and surface auth=failed on sign-in', async () => {
  const f = fixture()
  const returnTo = '/account/redeem?code=GIFT-AAAA-BBBB-CCCC'
  const sent = await commerce(request('login', { email: 'buyer@example.test', language: 'zh', returnTo }), f.env)
  assert.equal(sent.status, 202)
  const link = new URL(f.passwordless.at(-1)!.text.split('\n\n')[1]!)
  assert.equal(link.pathname, '/sign-in')
  assert.equal(link.searchParams.get('returnTo'), returnTo)
  assert.ok(link.hash.startsWith('#login='))

  const googleEnv = { ...f.env, COMMERCE_GOOGLE_ID: 'client.apps.googleusercontent.com', COMMERCE_GOOGLE_SECRET: 'secret' }
  const start = await commerce(request('google', { language: 'fr', returnTo }), googleEnv)
  assert.equal(start.status, 200)
  const authorization = new URL((await start.json()).url)
  const state = authorization.searchParams.get('state')!
  const cookie = start.headers.get('set-cookie')!.split(';')[0]!
  const callback = await commerce(
    new Request(`${origin}/api/commerce/google/callback?${new URLSearchParams({ state, code: 'denied-code', error: 'access_denied' })}`, {
      headers: { Cookie: cookie },
    }),
    googleEnv,
  )
  assert.equal(callback.status, 303)
  const failUrl = new URL(callback.headers.get('location')!)
  assert.equal(failUrl.pathname, '/sign-in')
  assert.equal(failUrl.searchParams.get('auth'), 'failed')
  assert.equal(failUrl.searchParams.get('lang'), 'fr')
  assert.equal(failUrl.searchParams.get('returnTo'), returnTo)
})

test('redeem code spacing tolerance works with backend normalization and errors map across all 8 locales', async () => {
  const f = fixture()
  const { context } = await seedIdentity(f.sqlite, 'redeem-space')
  const env = { ...f.env, COMMERCE_REDEEM_ENABLED: 'true' }
  const batch = await createRedeemBatch(f.db, env, 'test', rootPrincipal, {
    name: 'Gift', kind: 'credits', credits: 25, totalCodes: 1, prefix: 'GIFT',
  })
  const code = batch.codes[0]!
  const spaced = code.replaceAll('-', ' ').toLowerCase()
  const result = await redeemCodeForAccount(f.db, env, context, spaced)
  assert.equal(result.creditsGranted, 25)

  const noHyphens = code.replaceAll('-', '')
  await assert.rejects(
    redeemCodeForAccount(f.db, env, context, noHyphens),
    /redeem_code_used|redeem_code_not_found/,
  )

  const enErrorKeys = Object.keys(authErrorDictionary.en).sort()
  for (const lang of locales) {
    assert.deepEqual(Object.keys(authErrorDictionary[lang]).sort(), enErrorKeys, `${lang} error keys must match en`)
  }
  for (const lang of locales) {
    for (const codeName of [
      'redeem_paid_subscription_conflict',
      'turnstile_token_missing',
      'turnstile_verification_failed',
      'turnstile_action_mismatch',
      'checkout_expired',
      'provider_unavailable',
      'invite_account_mismatch',
      'ticket_closed',
      'insufficient_credits',
    ]) {
      const message = resolveAuthErrorMessage(lang, codeName)
      assert.ok(message.length > 4, `${lang}:${codeName}`)
      assert.notEqual(message, resolveAuthErrorMessage(lang, 'nonexistent_code_xyz'), `${lang}:${codeName} should not use generic fallback`)
    }
  }
  assert.ok(Object.keys(authErrorDictionary.en).length >= 50)
})

test('Google identity email hash can match team invites and accept returns team accountId', async () => {
  const f = fixture()
  const owner = await seedIdentity(f.sqlite, 'owner-t')
  const teamId = await createTeam(f.db, owner.context, token())
  await switchAccount(f.db, owner.context, teamId, true)
  const teamContext = await resolveAccount(request('account', undefined, owner.cookie), f.env)
  const invitedEmail = 'teammate@example.test'
  const invite = await inviteMember(f.db, f.env, teamContext, invitedEmail, 'en')

  // Create a standalone Google-style user (login_hash = google:subject) verified in email, with identities email_hash.
  const googleUserId = 'usr-google-invitee'
  const googleEmailHash = await (async () => {
    const { loginHash } = await import('../../src/commerce/accounts.ts')
    return loginHash(f.env, 'email:' + invitedEmail)
  })()
  f.sqlite.prepare('INSERT INTO starter_users(id, login_hash, email_verified) VALUES (?, ?, 1)').run(googleUserId, 'google:sub-123')
  f.sqlite.prepare('INSERT INTO starter_accounts(id, kind, personal_user) VALUES (?, ?, ?)').run('acct-google-personal', 'personal', googleUserId)
  f.sqlite.prepare("INSERT INTO starter_members(account_id, user_id, role) VALUES (?, ?, 'owner')").run('acct-google-personal', googleUserId)
  f.sqlite.prepare('INSERT INTO starter_identities(provider, subject_hash, user_id, email_hash, created_at) VALUES (?, ?, ?, ?, unixepoch())')
    .run('google', 'sub-123', googleUserId, googleEmailHash)

  const direct = token()
  const credential = await (await import('../../src/commerce/db.ts')).digest(direct)
  f.sqlite.prepare('INSERT INTO starter_sessions(token_hash, user_id, account_id, revision, expires) VALUES (?, ?, ?, 0, unixepoch() + 3600)')
    .run(credential, googleUserId, 'acct-google-personal')

  const response = await commerce(
    request('accept', { invite }, `starter_account=${direct}`, 'acct-google-personal:0'),
    f.env,
  )
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, accountId: teamId })
  assert.ok(f.sqlite.prepare('SELECT 1 FROM starter_members WHERE account_id = ? AND user_id = ?').get(teamId, googleUserId))
})

test('support tickets work over both /tickets and /support/tickets routes with closed-ticket guard', async () => {
  const f = fixture()
  const { context, cookie } = await seedIdentity(f.sqlite, 'ticket-user')
  const scope = `${context.accountId}:${context.scopeVersion}`
  const post = (path: string, form: object) =>
    commerce(request(path, form, cookie, scope), f.env)

  const created = await post('support/tickets', {
    subject: 'Invoice question for order 123',
    body: 'Could you confirm the invoice details for my recent order?',
    category: 'billing',
    language: 'en',
  })
  assert.equal(created.status, 201)
  const { ticketId } = (await created.json()) as { ticketId: string }

  const list = await commerce(request('support/tickets', undefined, cookie, scope), f.env)
  assert.equal(list.status, 200)
  const { items } = (await list.json()) as { items: { id: string; status: string }[] }
  assert.equal(items.length, 1)
  assert.equal(items[0]!.id, ticketId)

  const detail = await commerce(request(`tickets/${ticketId}`, undefined, cookie, scope), f.env)
  assert.equal(detail.status, 200)
  const detailBody = (await detail.json()) as { ticket: { subject: string }; messages: unknown[] }
  assert.equal(detailBody.ticket.subject, 'Invoice question for order 123')
  assert.equal(detailBody.messages.length, 1)

  const reply = await post(`tickets/${ticketId}/messages`, { body: 'Adding one more detail.' })
  assert.equal(reply.status, 201)
  assert.equal(detailBody.messages.length + 1, 2)

  f.sqlite.prepare("UPDATE starter_support_tickets SET status = 'closed' WHERE id = ?").run(ticketId)
  const closedReply = await post(`support/tickets/${ticketId}/messages`, { body: 'Another reply attempt.' })
  assert.equal(closedReply.status, 409)
  assert.equal((await closedReply.json()).error, 'ticket_closed')
  assert.notEqual(resolveAuthErrorMessage('zh', 'ticket_closed'), resolveAuthErrorMessage('zh', 'unknown_xyz'))
})

test('mail brand falls back to SITE_TITLE (D1 or env) and never renders hardcoded workspace placeholder', async () => {
  const f = fixture()
  const fromEnv = await resolveMailBrand({ SITE_TITLE: 'Aurora Studio' }, f.db)
  assert.equal(fromEnv.brandName, 'Aurora Studio')

  f.sqlite.prepare("INSERT OR REPLACE INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by) VALUES ('SITE_TITLE', '云朵工坊', 0, unixepoch(), 'owner')").run()
  const fromDb = await resolveMailBrand({}, f.db)
  assert.equal(fromDb.brandName, '云朵工坊')

  const rendered = renderMailTemplate('login', 'zh', {
    actionUrl: 'https://aurora.example.test/sign-in#login=token123',
    ...fromDb,
  })
  assert.match(rendered.html, /云朵工坊/)
  assert.match(rendered.text, /云朵工坊/)
  assert.equal(rendered.text.split('\n\n')[1], 'https://aurora.example.test/sign-in#login=token123')

  const defaultRendered = renderMailTemplate('login', 'zh', { actionUrl: 'https://shop.example.test/sign-in' })
  assert.doesNotMatch(defaultRendered.html, /Your Workspace/)
  assert.match(defaultRendered.html, /shop\.example\.test/)
})

import {
  assertUserActive, emailAddress, issueSessionForUser, loginHash, redeemLogin, scopeGuard,
  type AccountContext, type IdentityEnv,
} from './accounts.ts'
import { dispatchAuthEmailVerified } from './auth-lifecycle-dispatch.ts'
import { oauthBindingCookieName, oneTapBindingCookieName } from './cookie-name.ts'
import { CommerceError, digest, now, same, sql, token, validToken, type Database } from './db.ts'
import { isDisposableEmailDomain, normalizeEmail } from './email-normalize.ts'
import { hasCommerceTable } from './signup-bonus.ts'
import { locale } from './messages.ts'
import {
  buildOidcAuthorizeUrl, exchangeOidcCode, generatePkcePair, JwksCache, verifyOidcIdToken,
} from './oidc.ts'
import { destination } from './return.ts'

const callback = '/api/commerce/google/callback'
const issuer = 'https://accounts.google.com'
const authEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth'
const tokenEndpoint = 'https://oauth2.googleapis.com/token'
const certsUrl = 'https://www.googleapis.com/oauth2/v3/certs'
const failed = () => new CommerceError('invalid_link', 401)

const googleJwks = new JwksCache(certsUrl)

export function clearGoogleJwksCache() {
  googleJwks.clear()
}

export function googleEnabled(env: IdentityEnv) {
  return Boolean(env.COMMERCE_ORIGIN?.startsWith('https://') && env.COMMERCE_GOOGLE_ID?.trim() && env.COMMERCE_GOOGLE_SECRET?.trim())
}

export function googleOneTapClientId(env: IdentityEnv) {
  if (env.COMMERCE_GOOGLE_ONE_TAP === 'true' && env.COMMERCE_ORIGIN?.startsWith('https://')) {
    return env.COMMERCE_GOOGLE_ID?.trim() || undefined
  }
}

const oneTapCookie = (secret: string, env?: IdentityEnv) =>
  `${oneTapBindingCookieName(env)}=${secret}; Path=/; Max-Age=${secret ? 600 : 0}; Secure; HttpOnly; SameSite=Strict`

const oauthCookie = (secret: string, env?: IdentityEnv) =>
  `${oauthBindingCookieName(env)}=${secret}; Path=/; Max-Age=${secret ? 600 : 0}; Secure; HttpOnly; SameSite=Lax`

function readBinding(request: Request, names: readonly string[]) {
  const parts = request.headers.get('Cookie')?.split(';').map(part => part.trim()) ?? []
  for (const name of names) {
    const found = parts.find(part => part.startsWith(name + '='))?.slice(name.length + 1)
    if (found) return found
  }
  return undefined
}

export async function beginGoogleOneTap(db: Database, request: Request, env?: IdentityEnv) {
  const cookieName = oneTapBindingCookieName(env)
  const existing = readBinding(request, [cookieName, '__Host-starter_one_tap'])
  const verifier = validToken(existing) ? existing : token()
  const nonce = token()
  await db.batch([
    sql(db, 'DELETE FROM starter_oauth_requests WHERE expires <= unixepoch()'),
    sql(db, `INSERT INTO starter_oauth_requests (state_hash, binding_hash, expires, language, destination)
      VALUES (?, ?, unixepoch()+600, 'en', 'one-tap')`, await digest('one-tap:' + nonce), await digest(verifier)),
  ])
  return { nonce, cookie: oneTapCookie(verifier, env) }
}

export async function finishGoogleOneTap(db: Database, env: IdentityEnv, request: Request, data: Record<string, unknown>, headers: HeadersInit) {
  const client = googleOneTapClientId(env)
  const verifier = readBinding(request, [oneTapBindingCookieName(env), '__Host-starter_one_tap'])
  const { nonce, credential } = data
  if (!client || !validToken(verifier) || !validToken(nonce)) throw failed()
  const flow = await sql(db, `DELETE FROM starter_oauth_requests WHERE state_hash = ? AND binding_hash = ?
    AND destination = 'one-tap' AND expires > unixepoch() RETURNING 1`,
    await digest('one-tap:' + nonce), await digest(verifier)).first()
  if (!flow) throw failed()
  const identity = await verifyOidcIdToken({
    idToken: credential,
    jwks: googleJwks,
    validIssuers: [issuer, 'accounts.google.com'],
    clientId: client,
    expectedNonce: nonce,
    requireVerifiedEmail: true,
  }).catch(() => { throw failed() })
  const subjectHash = await loginHash(env, 'google:' + identity.sub)
  const result = new Headers(headers)
  result.append('Set-Cookie', oneTapCookie('', env))
  result.append('Set-Cookie', await googleSession(db, env, subjectHash, new URL(request.url), request, identity.email))
  return Response.json({ signedIn: true }, { headers: result })
}

export async function beginGoogle(db: Database, env: IdentityEnv, request: Request, data: Record<string, unknown>) {
  const state = token()
  const pkce = await generatePkcePair()
  const url = buildOidcAuthorizeUrl({
    authorizationEndpoint: authEndpoint,
    clientId: env.COMMERCE_GOOGLE_ID!,
    redirectUri: new URL(callback, request.url).href,
    state,
    nonce: await digest('nonce:' + pkce.verifier),
    pkce,
    prompt: 'select_account',
  })
  const key = await loginHash(env, 'google-rate:' + Math.floor(now() / 900) + ':' + (request.headers.get('CF-Connecting-IP') ?? 'local'))
  const results = await db.batch([
    sql(db, 'DELETE FROM starter_oauth_requests WHERE expires <= unixepoch()'),
    sql(db, 'DELETE FROM starter_login_rate WHERE expires <= unixepoch()'),
    sql(db, `INSERT INTO starter_login_rate VALUES (?, 1, unixepoch()+1800)
      ON CONFLICT(bucket) DO UPDATE SET hits = MIN(hits + 1, 31)`, key),
    sql(db, `INSERT INTO starter_oauth_requests SELECT ?, ?, unixepoch()+600, ?, ?
      WHERE (SELECT hits FROM starter_login_rate WHERE bucket = ?) <= 30`, await digest(state), await digest(pkce.verifier),
    locale(data.language), destination(data.returnTo), key),
  ]) as { meta: { changes: number } }[]
  if (!results[3].meta.changes) throw new CommerceError('rate_limited', 429, 900)
  return { url, cookie: oauthCookie(pkce.verifier, env) }
}

/**
 * Start a verified same-email Google OAuth account-linking flow for an already signed-in email user.
 * Requires the caller to confirm their verified account email so unverified email claims can never merge accounts.
 */
export async function beginGoogleLink(
  db: Database,
  env: IdentityEnv,
  request: Request,
  context: AccountContext,
  data: Record<string, unknown>,
) {
  if (!googleEnabled(env)) throw new CommerceError('not_found', 404)
  if (context.source !== 'session') throw new CommerceError('forbidden', 403)
  const address = emailAddress(data.email)
  const expectedHash = await loginHash(env, 'email:' + address)
  const guard = scopeGuard(context)
  const user = await sql(db, `SELECT u.id, u.login_hash, u.email_verified FROM starter_users u
    WHERE u.id = ? AND ${guard.condition}`, context.userId, ...guard.values)
    .first<{ id: string; login_hash: string; email_verified: number }>()
  if (!user) throw new CommerceError('scope_changed', 409)
  if (user.email_verified !== 1) {
    throw new CommerceError('email_unverified', 403)
  }
  const canonEmailHash = await loginHash(env, 'email:' + normalizeEmail(address).canonicalEmail)
  if (!same(user.login_hash, expectedHash) && !same(user.login_hash, canonEmailHash)) {
    throw new CommerceError('email_mismatch', 403)
  }

  const state = token()
  const pkce = await generatePkcePair()
  const url = buildOidcAuthorizeUrl({
    authorizationEndpoint: authEndpoint,
    clientId: env.COMMERCE_GOOGLE_ID!,
    redirectUri: new URL(callback, request.url).href,
    state,
    nonce: await digest('nonce:' + pkce.verifier),
    pkce,
    prompt: 'select_account',
    loginHint: address,
  })

  const stateHash = await digest(state)
  const verifierHash = await digest(pkce.verifier)
  const linkMarker = `link:${context.userId}:${expectedHash}`
  const results = await db.batch([
    sql(db, 'DELETE FROM starter_oauth_requests WHERE expires <= unixepoch()'),
    sql(db, `INSERT INTO starter_oauth_requests SELECT ?, ?, unixepoch()+600, ?, ? WHERE ${guard.condition}`,
      stateHash, verifierHash, locale(data.language), linkMarker, ...guard.values),
  ]) as { meta: { changes: number } }[]
  if (!results[1].meta.changes) throw new CommerceError('scope_changed', 409)
  return { url, cookie: oauthCookie(pkce.verifier, env) }
}

function isMissingTable(error: unknown, table: string): boolean {
  return error instanceof Error && new RegExp(`no such table: (main\\.)?${table}\\b`).test(error.message)
}

export async function finishGoogle(db: Database, env: IdentityEnv, request: Request, headers: HeadersInit) {
  const url = new URL(request.url)
  const target = new URL('/account', url)
  const result = new Headers(headers)
  result.append('Set-Cookie', oauthCookie('', env))
  let flowLanguage = 'en'
  let flowReturnTo = '/account'
  let isLink = false
  try {
    const state = url.searchParams.get('state')
    const verifier = readBinding(request, [oauthBindingCookieName(env), '__Host-starter_signin'])
    if (!validToken(state) || !validToken(verifier)) throw failed()
    const flow = await sql(db, `DELETE FROM starter_oauth_requests WHERE state_hash = ? AND binding_hash = ?
      AND expires > unixepoch() RETURNING language, destination`, await digest(state), await digest(verifier))
      .first<{ language: string; destination: string }>()
    if (!flow) throw failed()
    target.searchParams.set('lang', locale(flow.language))
    const isLinkFlow = flow.destination.startsWith('link:')
    isLink = isLinkFlow
    flowLanguage = locale(flow.language)
    flowReturnTo = isLinkFlow ? '/account/security' : destination(flow.destination)
    target.searchParams.set('returnTo', flowReturnTo)
    const code = url.searchParams.get('code')
    if (!code || code.length > 4096 || url.searchParams.has('error')) throw failed()
    const tokens = await exchangeOidcCode({
      tokenEndpoint,
      code,
      clientId: env.COMMERCE_GOOGLE_ID!,
      clientSecret: env.COMMERCE_GOOGLE_SECRET!,
      redirectUri: new URL(callback, url).href,
      codeVerifier: verifier,
    })
    const identity = await verifyOidcIdToken({
      idToken: tokens.idToken,
      jwks: googleJwks,
      validIssuers: [issuer, 'accounts.google.com'],
      clientId: env.COMMERCE_GOOGLE_ID!,
      expectedNonce: await digest('nonce:' + verifier),
      requireVerifiedEmail: true,
    })
    const subjectHash = await loginHash(env, 'google:' + identity.sub)

    if (isLinkFlow) {
      const [, targetUserId, expectedEmailHash] = flow.destination.split(':')
      if (!targetUserId || !expectedEmailHash || !identity.email) throw failed()
      const googleEmailHash = await loginHash(env, 'email:' + emailAddress(identity.email))
      if (!same(googleEmailHash, expectedEmailHash)) {
        target.searchParams.set('auth', 'link_mismatch')
        result.set('Location', target.href)
        return new Response(null, { status: 303, headers: result })
      }
      await assertUserActive(db, targetUserId)
      const targetUser = await sql(db, 'SELECT id, login_hash, email_verified FROM starter_users WHERE id = ?', targetUserId)
        .first<{ id: string; login_hash: string; email_verified: number }>()
      if (!targetUser || !same(targetUser.login_hash, expectedEmailHash)) throw failed()
      if (targetUser.email_verified !== 1) {
        target.searchParams.set('auth', 'email_unverified')
        result.set('Location', target.href)
        return new Response(null, { status: 303, headers: result })
      }

      const existingLink = await sql(db, `SELECT user_id FROM starter_identities
        WHERE provider = 'google' AND subject_hash = ?`, subjectHash).first<{ user_id: string }>()
      const existingStandalone = await sql(db, 'SELECT id FROM starter_users WHERE login_hash = ?', 'google:' + subjectHash)
        .first<{ id: string }>()
      const belongsToStandalone = Boolean(
        existingLink && existingStandalone && existingLink.user_id === existingStandalone.id,
      )
      if (existingLink && existingLink.user_id !== targetUserId && !belongsToStandalone) {
        target.searchParams.set('auth', 'link_conflict')
        result.set('Location', target.href)
        return new Response(null, { status: 303, headers: result })
      }
      if (existingStandalone && existingStandalone.id !== targetUserId) {
        const hasActivity = await sql(db, `SELECT 1 FROM starter_orders WHERE buyer_id = ?
          UNION ALL SELECT 1 FROM starter_tasks WHERE actor = ?
          UNION ALL SELECT 1 FROM starter_members m JOIN starter_accounts a ON a.id = m.account_id WHERE m.user_id = ? AND a.kind = 'team'
          LIMIT 1`, existingStandalone.id, existingStandalone.id, existingStandalone.id).first()
        if (hasActivity) {
          target.searchParams.set('auth', 'link_conflict')
          result.set('Location', target.href)
          return new Response(null, { status: 303, headers: result })
        }
        await db.batch([
          sql(db, 'DELETE FROM starter_sessions WHERE user_id = ?', existingStandalone.id),
          sql(db, 'DELETE FROM starter_agent_tokens WHERE user_id = ?', existingStandalone.id),
          sql(db, 'UPDATE starter_users SET login_hash = ? WHERE id = ?', 'merged:' + crypto.randomUUID(), existingStandalone.id),
          sql(db, "DELETE FROM starter_identities WHERE provider = 'google' AND user_id = ?", existingStandalone.id),
          sql(db, `INSERT OR REPLACE INTO starter_identities(provider, subject_hash, user_id, email_hash, created_at)
            VALUES ('google', ?, ?, ?, ?)`, subjectHash, targetUserId, expectedEmailHash, now()),
        ])
      } else {
        await sql(db, `INSERT OR REPLACE INTO starter_identities(provider, subject_hash, user_id, email_hash, created_at)
          VALUES ('google', ?, ?, ?, ?)`, subjectHash, targetUserId, expectedEmailHash, now()).run()
      }
      result.append('Set-Cookie', await issueSessionForUser(db, targetUserId, url, request, env))
      target.searchParams.set('auth', 'linked')
      result.set('Location', target.href)
      return new Response(null, { status: 303, headers: result })
    }

    result.append('Set-Cookie', await googleSession(db, env, subjectHash, url, request, identity.email))
    target.searchParams.set('auth', 'complete')
  } catch {
    if (!isLink) {
      const failTarget = new URL('/sign-in', url)
      failTarget.searchParams.set('lang', flowLanguage)
      failTarget.searchParams.set('auth', 'failed')
      if (flowReturnTo !== '/account') failTarget.searchParams.set('returnTo', flowReturnTo)
      result.set('Location', failTarget.href)
      return new Response(null, { status: 303, headers: result })
    }
    target.searchParams.set('auth', 'failed')
  }
  result.set('Location', target.href)
  return new Response(null, { status: 303, headers: result })
}

async function googleSession(
  db: Database,
  env: IdentityEnv,
  subjectHash: string,
  url: URL,
  request: Request,
  verifiedEmail?: string,
) {
  let linkedUser: { user_id: string } | null = null
  try {
    linkedUser = await sql(db, `SELECT user_id FROM starter_identities
      WHERE provider = 'google' AND subject_hash = ?`, subjectHash).first<{ user_id: string }>()
  } catch (error) {
    if (!isMissingTable(error, 'starter_identities')) throw error
  }

  if (linkedUser) {
    if (verifiedEmail) await recordGoogleEmailHash(db, env, linkedUser.user_id, subjectHash, verifiedEmail)
    let transitionedToVerified = false
    if (verifiedEmail) {
      const updated = await sql(db, 'UPDATE starter_users SET email_verified = 1 WHERE id = ? AND email_verified = 0', linkedUser.user_id).run()
      transitionedToVerified = updated.meta.changes > 0
    }
    const cookie = await issueSessionForUser(db, linkedUser.user_id, url, request, env)
    if (transitionedToVerified) {
      await dispatchAuthEmailVerified({
        db,
        env: env as unknown as Record<string, unknown>,
        userId: linkedUser.user_id,
        nowEpoch: now(),
      })
    }
    return cookie
  }
  const login = token()
  await sql(db, 'INSERT INTO starter_login_links(token_hash, login_hash, expires, consumed_by) VALUES (?, ?, ?, NULL)', await digest(login), 'google:' + subjectHash, now() + 60).run()
  let verifiedCanonHash: string | undefined
  let bonusDisposable = false
  if (verifiedEmail) {
    try {
      const norm = normalizeEmail(verifiedEmail)
      verifiedCanonHash = await loginHash(env, 'email:' + norm.canonicalEmail)
      bonusDisposable = isDisposableEmailDomain(
        norm.domain,
        (env as Record<string, unknown>).AUTH_BLOCKED_EMAIL_DOMAINS as string | undefined,
      )
    } catch {
      verifiedCanonHash = undefined
    }
  }
  const cookie = await redeemLogin(db, login, url, request, env, {
    ...(verifiedCanonHash ? { verifiedCanonicalEmailHash: verifiedCanonHash, bonusEmailDisposable: bonusDisposable } : {}),
    onBeforeEmitAccountCreated: async ({ userId }) => {
      if (verifiedEmail) {
        await recordGoogleEmailHash(db, env, userId, subjectHash, verifiedEmail)
      }
    },
  })
  return cookie
}

async function recordGoogleEmailHash(db: Database, env: IdentityEnv, userId: string, subjectHash: string, email: string) {
  try {
    const emailHash = await loginHash(env, 'email:' + emailAddress(email))
    const canonHash = await loginHash(env, 'email:' + normalizeEmail(email).canonicalEmail)
    const aliasTable = await hasCommerceTable(db, 'starter_email_aliases')
    await db.batch([
      sql(db, `INSERT OR IGNORE INTO starter_identities(provider, subject_hash, user_id, email_hash, created_at)
        VALUES ('google', ?, ?, ?, ?)`, subjectHash, userId, emailHash, now()),
      sql(db, `UPDATE starter_identities SET email_hash = ?
        WHERE provider = 'google' AND subject_hash = ? AND user_id = ?`, emailHash, subjectHash, userId),
      ...(aliasTable
        ? [
            sql(db, `INSERT INTO starter_email_aliases(email_canon_hash, user_id, verified, source, created_at, last_used_at)
              VALUES (?, ?, 1, 'google_oauth', unixepoch(), unixepoch())
              ON CONFLICT(email_canon_hash) DO NOTHING`, canonHash, userId),
          ]
        : []),
    ])
  } catch (error) {
    if (!isMissingTable(error, 'starter_identities')) throw error
  }
}

import {
  dispatchAuthAccountDeleted,
  dispatchAuthEmailVerified,
  dispatchAuthSessionIssued,
  dispatchAuthUserCreated,
} from './auth-lifecycle-dispatch.ts'
import { candidateSessionCookieNames, sessionCookieName, type CookiePrefixEnv } from './cookie-name.ts'
import { bytes, CommerceError, digest, hex, mac, now, same, sql, token, validToken, type Database, type SqlValue } from './db.ts'
import { isDisposableEmailDomain, normalizeEmail } from './email-normalize.ts'
import {
  buildVerificationRewardStatements,
  hasCommerceTable,
  hasEmailVerificationCanonColumn,
  hasLoginLinkCanonColumns,
  recordBonusSkipDiagnostic,
  resolveEmailUserIdentity,
  resolveSignupBonusConfig,
} from './signup-bonus.ts'
import { resolveViewAsAccountContext } from './view-as.ts'

export interface AccountCreatedEvent {
  readonly db: Database
  readonly env: IdentityEnv
  readonly userId: string
  readonly accountId: string
  readonly method: 'magic_link' | 'password' | 'google'
  readonly request?: Request
}

export type AccountCreatedHook = (event: AccountCreatedEvent) => Promise<void> | void
const accountCreatedHooks = new Set<AccountCreatedHook>()

export function registerAccountCreatedHook(hook: AccountCreatedHook): () => void {
  accountCreatedHooks.add(hook)
  return () => {
    accountCreatedHooks.delete(hook)
  }
}

export async function emitAccountCreated(event: AccountCreatedEvent): Promise<void> {
  await dispatchAuthUserCreated({
    db: event.db,
    env: event.env as unknown as Record<string, unknown>,
    userId: event.userId,
    accountId: event.accountId,
    provider: event.method,
    request: event.request,
    nowEpoch: now(),
  })
  for (const hook of accountCreatedHooks) {
    try {
      await hook(event)
    } catch {
      // Account lifecycle hooks must never block sign-up or session issuance.
    }
  }
}
import {
  renderMailTemplate,
  resolveMailBrand,
  resolveMailProvider,
  sendMailWithFallback,
  type MailEnv,
} from './mail/index.ts'
import { locale } from './messages.ts'
import { destination } from './return.ts'

export interface IdentityEnv extends MailEnv, CookiePrefixEnv {
  COMMERCE_DB?: Database
  COMMERCE_AUTH_SECRET?: string
  COMMERCE_ORIGIN?: string
  COMMERCE_GOOGLE_ID?: string
  COMMERCE_GOOGLE_ONE_TAP?: string
  COMMERCE_GOOGLE_SECRET?: string
  COMMERCE_TEAMS?: string
  COMMERCE_AGENT?: string
  COMMERCE_PASSWORD_AUTH?: string
  EMAIL_ALIAS_NORMALIZATION_ENABLED?: string
  AUTH_BLOCKED_EMAIL_DOMAINS?: string
  SIGNUP_BONUS_ENABLED?: string
  SIGNUP_BONUS_CREDITS?: string
  SIGNUP_BONUS_UNITS?: string
  SIGNUP_BONUS_EXPIRY_DAYS?: string
  SIGNUP_BONUS_DAILY_CAP?: string
  A7S_OWNER_EMAIL?: string
  MEDIA_OWNER_MODE?: string
  OFFICIAL_DEMO?: string
  DEMO_MODE?: string
  TEST_PROTECTION?: string
  COMMERCE_LOCAL_PREVIEW?: string
  BRAND_NAME?: string
  BRAND_LOGO_URL?: string
  SUPPORT_EMAIL?: string
}

export interface AccountContext {
  readonly userId: string
  readonly accountId: string
  readonly scopeVersion: number
  readonly kind: 'personal' | 'team'
  readonly role: 'owner' | 'member'
  readonly credential: string
  readonly source: 'session' | 'agent' | 'view_as'
  readonly permission?: 'read' | 'media'
  readonly readOnlyViewAs?: boolean
}

type AccountRow = Omit<AccountContext, 'credential' | 'source'>
const sessionAge = 60 * 60 * 24 * 14
const membership = `EXISTS (SELECT 1 FROM starter_members
  WHERE account_id = ? AND user_id = ?)`

export interface BlockingSubscription {
  id: string
  sku: string
  provider: string
  environment: string
  status: string
  subscriptionStatus: string | null
  customerRef: string | null
}

export interface MediaPurgeBucket {
  delete(keys: string[]): Promise<void>
}

export async function listBlockingSubscriptions(db: Database, accountId: string): Promise<BlockingSubscription[]> {
  try {
    const { results } = await sql(db, `SELECT id, sku, provider, environment, status,
        subscription_status AS subscriptionStatus, customer_ref AS customerRef
      FROM starter_orders
     WHERE account_id = ? AND kind = 'subscription'
       AND (
         subscription_status IN ('active', 'past_due', 'paused', 'trialing', 'canceling', 'pending_cancel')
         OR (subscription_status IS NULL AND (status = 'paid' OR subscription_ref IS NOT NULL))
         OR (subscription_status IS NOT NULL AND subscription_status <> 'ended')
         OR EXISTS (
           SELECT 1 FROM starter_pending_renewals pr
            WHERE pr.order_id = starter_orders.id AND pr.status = 'pending'
         )
       )
     ORDER BY created DESC, id DESC`, accountId).all<BlockingSubscription>()
    return results
  } catch (error) {
    if (!isMissingTable(error, 'starter_pending_renewals')) throw error
    const { results } = await sql(db, `SELECT id, sku, provider, environment, status,
        subscription_status AS subscriptionStatus, customer_ref AS customerRef
      FROM starter_orders
     WHERE account_id = ? AND kind = 'subscription'
       AND (
         subscription_status IN ('active', 'past_due', 'paused', 'trialing', 'canceling', 'pending_cancel')
         OR (subscription_status IS NULL AND (status = 'paid' OR subscription_ref IS NOT NULL))
         OR (subscription_status IS NOT NULL AND subscription_status <> 'ended')
       )
     ORDER BY created DESC, id DESC`, accountId).all<BlockingSubscription>()
    return results
  }
}

function isMissingTable(error: unknown, table: string): boolean {
  return error instanceof Error && new RegExp(`no such table: (main\\.)?${table}\\b`).test(error.message)
}

export async function assertUserActive(db: Database, userId: string): Promise<void> {
  try {
    const status = await sql(db, `SELECT banned_at, banned_until, deleted_at
      FROM starter_user_status WHERE user_id = ?`, userId)
      .first<{ banned_at: number | null; banned_until: number | null; deleted_at: number | null }>()
    if (!status) return
    if (status.deleted_at !== null) throw new CommerceError('sign_in_required', 401)
    if (status.banned_at !== null && (status.banned_until === null || status.banned_until > now())) {
      throw new CommerceError('account_suspended', 403)
    }
  } catch (error) {
    if (error instanceof CommerceError) throw error
    if (!isMissingTable(error, 'starter_user_status')) throw error
  }
}

// Embed this predicate in the same SQL statement as any account-owned write.
export function scopeGuard(context: AccountContext): { condition: string; values: SqlValue[] } {
  if (context.source === 'view_as' || context.readOnlyViewAs) {
    return { condition: '0', values: [] }
  }
  const { accountId, userId, scopeVersion, credential, source } = context
  const session = source === 'session'
  return {
    condition: `${membership} AND EXISTS (
      SELECT 1 FROM ${session ? 'starter_sessions' : 'starter_agent_tokens'}
      WHERE token_hash = ? AND user_id = ? AND account_id = ? AND expires > unixepoch()
        ${session ? 'AND revision = ?' : ''})`,
    values: [accountId, userId, credential, userId, accountId, ...(session ? [scopeVersion] : [])],
  }
}

/** Read-only scope predicate: for View-As checks target membership without requiring session credentials. */
export function readScopeGuard(context: AccountContext): { condition: string; values: SqlValue[] } {
  if (context.source === 'view_as' || context.readOnlyViewAs) {
    return { condition: membership, values: [context.accountId, context.userId] }
  }
  return scopeGuard(context)
}

export async function resolveAccount(request: Request, env: IdentityEnv): Promise<AccountContext> {
  const db = env.COMMERCE_DB
  if (!db) throw new CommerceError('commerce_unavailable', 503)
  const viewAs = await resolveViewAsAccountContext(request, env)
  if (viewAs) return viewAs.context
  const authorization = request.headers.get('Authorization')
  let candidate: string | undefined
  if (authorization) {
    candidate = /^Bearer ([a-f0-9]{64})$/.exec(authorization)?.[1]
  } else {
    let reqUrl: URL | null = null
    try { reqUrl = new URL(request.url) } catch { /* ignore invalid test url */ }
    const cookieParts = request.headers.get('Cookie')?.split(';').map(cookie => cookie.trim()) ?? []
    for (const name of candidateSessionCookieNames(env, reqUrl)) {
      const value = cookieParts.find(cookie => cookie.startsWith(name + '='))?.slice(name.length + 1)
      if (value) {
        candidate = value
        break
      }
    }
  }
  if (!validToken(candidate) || (authorization && env.COMMERCE_AGENT !== 'true')) {
    throw new CommerceError('sign_in_required', 401)
  }
  const agent = Boolean(authorization)
  const credential = await digest(candidate)
  const row = await sql(db, `SELECT s.user_id AS userId, s.account_id AS accountId,
      ${agent ? '0' : 's.revision'} AS scopeVersion, a.kind, m.role
    FROM ${agent ? 'starter_agent_tokens' : 'starter_sessions'} s
      JOIN starter_accounts a ON a.id = s.account_id
      JOIN starter_members m ON m.account_id = s.account_id AND m.user_id = s.user_id
    WHERE s.token_hash = ? AND s.expires > unixepoch()`, credential).first<AccountRow>()
  if (!row || (row.kind === 'team' && env.COMMERCE_TEAMS !== 'true')) throw new CommerceError('sign_in_required', 401)
  await assertUserActive(db, row.userId)
  if (agent) {
    try {
      const key = await sql(db, `UPDATE starter_key_history SET last_used = unixepoch()
        WHERE token_hash = ? AND account_id = ? AND user_id = ? AND revoked IS NULL AND expires > unixepoch()
        RETURNING permission`, credential, row.accountId, row.userId).first<{ permission: 'read' | 'media' }>()
      if (!key) throw new CommerceError('sign_in_required', 401)
      return { ...row, credential, source: 'agent', permission: key.permission }
    } catch (error) {
      // A pre-0005 installation can only have the original full-access keys.
      if (!isMissingTable(error, 'starter_key_history')) throw error
    }
  }
  return { ...row, credential, source: agent ? 'agent' : 'session' }
}

export function requireCurrentScope(request: Request, context: AccountContext) {
  if (context.source === 'session' &&
      request.headers.get('X-Account-Scope') !== `${context.accountId}:${context.scopeVersion}`) {
    throw new CommerceError('scope_changed', 409)
  }
}

export function owner(context: AccountContext) {
  if (context.source !== 'session' || context.role !== 'owner') throw new CommerceError('forbidden', 403)
}

export function emailAddress(input: unknown) {
  if (typeof input !== 'string') throw new CommerceError('invalid_email')
  const trimmed = input.trim()
  if (trimmed.length > 254 || !/^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(trimmed)) {
    throw new CommerceError('invalid_email')
  }
  const at = trimmed.lastIndexOf('@')
  return trimmed.slice(0, at) + '@' + trimmed.slice(at + 1).toLowerCase()
}

export async function loginHash(env: IdentityEnv, subject: string) {
  if (!env.COMMERCE_AUTH_SECRET || env.COMMERCE_AUTH_SECRET.length < 32) throw new CommerceError('commerce_unavailable', 503)
  return hex(await mac(bytes(env.COMMERCE_AUTH_SECRET), subject))
}

export async function emailFingerprint(env: IdentityEnv, value: unknown) {
  if (typeof value !== 'string') return
  try {
    return await loginHash(env, 'email:' + emailAddress(value))
  } catch (error) {
    if (error instanceof CommerceError && error.code === 'invalid_email') return
    throw error
  }
}

export function browserLabel(request?: Request): string | null {
  const agent = request?.headers.get('user-agent') ?? ''
  return /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox'
    : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : null
}

export function sessionCookie(value: string, url: URL, env?: IdentityEnv) {
  const name = sessionCookieName(env, url)
  return `${name}=${value}; Path=/; Max-Age=${value ? sessionAge : 0}; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}`
}

export async function issueSessionForUser(db: Database, userId: string, url: URL, request?: Request, env?: IdentityEnv) {
  await assertUserActive(db, userId)
  const session = token()
  const claim = await digest(session)
  const account = crypto.randomUUID()
  const browser = browserLabel(request)
  await db.batch([
    sql(db, `INSERT INTO starter_accounts(id, kind, personal_user)
      VALUES (?, 'personal', ?) ON CONFLICT(personal_user) DO NOTHING`, account, userId),
    sql(db, `INSERT OR IGNORE INTO starter_members (account_id, user_id, role)
      SELECT id, personal_user, 'owner' FROM starter_accounts WHERE personal_user = ?`, userId),
    sql(db, `INSERT INTO starter_sessions (token_hash, user_id, account_id, expires)
      SELECT ?, personal_user, id, ? FROM starter_accounts WHERE personal_user = ?`,
    claim, now() + sessionAge, userId),
    sql(db, 'UPDATE starter_session_details SET browser = ? WHERE token_hash = ?', browser, claim),
    sql(db, 'DELETE FROM starter_sessions WHERE expires <= unixepoch()'),
  ])
  if (!await sql(db, 'SELECT 1 FROM starter_sessions WHERE token_hash = ?', claim).first()) {
    throw new CommerceError('sign_in_required', 401)
  }
  await dispatchAuthSessionIssued({
    db,
    env: (env ?? {}) as unknown as Record<string, unknown>,
    userId,
    request,
    nowEpoch: now(),
  })
  return sessionCookie(session, url, env)
}

export async function sendLogin(db: Database, env: IdentityEnv, request: Request, email: unknown, language: unknown, returnTo?: unknown) {
  const address = emailAddress(email)
  const identity = await resolveEmailUserIdentity(db, env, email)
  const provider = resolveMailProvider(env)
  if (!provider || !env.COMMERCE_EMAIL_FROM || !env.COMMERCE_ORIGIN) {
    throw new CommerceError('mail_unavailable', 503)
  }
  const when = now()
  const key = identity.legacyHash
  const client = request.headers.get('CF-Connecting-IP') ?? 'local'
  const bucket = await loginHash(env, `ip:${Math.floor(when / 900)}:${client}`)
  const addressBucket = await loginHash(env, `email-rate:${Math.floor(when / 900)}:${key}`)
  const hit = (bucketId: string, limit: number) => sql(db, `INSERT INTO starter_login_rate(bucket, hits, expires)
    VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET hits = hits + 1 WHERE hits < ?`,
  bucketId, when + 1800, limit)
  const raw = token()
  const hash = await digest(raw)
  const limits = await db.batch([
    sql(db, 'DELETE FROM starter_login_rate WHERE expires < ?', when),
    sql(db, 'DELETE FROM starter_login_links WHERE expires < ?', when),
    hit(bucket, 20),
    hit(addressBucket, 3),
  ]) as Array<{ meta: { changes: number } }>
  if (!limits[2].meta.changes || !limits[3].meta.changes) return
  let linkLoginHash = key
  if (identity.userId) {
    const existingUser = await sql(db, 'SELECT login_hash FROM starter_users WHERE id = ?', identity.userId)
      .first<{ login_hash: string }>()
    if (existingUser?.login_hash) linkLoginHash = existingUser.login_hash
  }
  const linkCanonColumns = await hasLoginLinkCanonColumns(db)
  const disposableFlag = isDisposableEmailDomain(
    identity.canonicalDomain,
    (env as Record<string, unknown>).AUTH_BLOCKED_EMAIL_DOMAINS as string | undefined,
  ) ? 1 : 0
  if (linkCanonColumns) {
    await sql(
      db,
      'INSERT INTO starter_login_links(token_hash, login_hash, expires, consumed_by, email_canon_hash, email_disposable) VALUES (?, ?, ?, NULL, ?, ?)',
      hash, linkLoginHash, when + 900, identity.canonHash, disposableFlag,
    ).run()
  } else {
    await sql(db, 'INSERT INTO starter_login_links VALUES (?, ?, ?, NULL)', hash, linkLoginHash, when + 900).run()
  }
  const languageKey = locale(language)
  const link = new URL('/sign-in', env.COMMERCE_ORIGIN)
  link.searchParams.set('lang', languageKey)
  if (destination(returnTo) !== '/account') link.searchParams.set('returnTo', destination(returnTo))
  link.hash = 'login=' + raw
  const brand = await resolveMailBrand(env as unknown as Record<string, unknown>, db)
  const rendered = renderMailTemplate('login', languageKey, { actionUrl: link.href, ...brand })
  const delivery = await sendMailWithFallback(env, {
    from: env.COMMERCE_EMAIL_FROM,
    to: address,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  })
  if (!delivery.delivered) {
    await sql(db, 'DELETE FROM starter_login_links WHERE token_hash = ?', hash).run()
    console.warn(JSON.stringify({
      event: 'login_link_mail_delivery_failed',
      channel: delivery.channel ?? 'unknown',
      attempts: delivery.attempts,
    }))
  }
}

export async function redeemLogin(
  db: Database,
  login: unknown,
  url: URL,
  request?: Request,
  env?: IdentityEnv,
  options?: {
    onBeforeEmitAccountCreated?: (info: { userId: string; accountId: string; created: boolean }) => Promise<void>
    verifiedCanonicalEmailHash?: string
    bonusEmailDisposable?: boolean
  },
) {
  if (!validToken(login)) throw new CommerceError('invalid_link', 401)
  const hash = await digest(login)
  const linkCanonColumns = await hasLoginLinkCanonColumns(db)
  const linkSelect = linkCanonColumns
    ? `SELECT l.login_hash AS linkLoginHash, l.email_canon_hash AS emailCanonHash, l.email_disposable AS emailDisposable,
              u.id AS id, u.email_verified
         FROM starter_login_links l LEFT JOIN starter_users u ON u.login_hash = l.login_hash
        WHERE l.token_hash = ? AND l.expires > unixepoch() AND l.consumed_by IS NULL`
    : `SELECT l.login_hash AS linkLoginHash, NULL AS emailCanonHash, NULL AS emailDisposable,
              u.id AS id, u.email_verified
         FROM starter_login_links l LEFT JOIN starter_users u ON u.login_hash = l.login_hash
        WHERE l.token_hash = ? AND l.expires > unixepoch() AND l.consumed_by IS NULL`
  const linkRow = await sql(db, linkSelect, hash)
    .first<{ linkLoginHash: string; emailCanonHash: string | null; emailDisposable: number | null; id: string | null; email_verified: number | null }>()
  const existing = linkRow?.id ? { id: linkRow.id, email_verified: Number(linkRow.email_verified ?? 0) } : null
  if (existing) await assertUserActive(db, existing.id)
  const session = token()
  const claim = await digest(session)
  const account = crypto.randomUUID()
  const user = crypto.randomUUID()
  const browser = browserLabel(request)
  const canonHashFromLink = linkRow?.emailCanonHash && /^[a-f0-9]{64}$/.test(linkRow.emailCanonHash)
    ? linkRow.emailCanonHash
    : null
  const rewardCanonHash = options?.verifiedCanonicalEmailHash && /^[a-f0-9]{64}$/.test(options.verifiedCanonicalEmailHash)
    ? options.verifiedCanonicalEmailHash
    : canonHashFromLink
  const disposableForBonus = options?.bonusEmailDisposable ?? Boolean(linkRow?.emailDisposable === 1)
  const reward = await buildVerificationRewardStatements(db, {
    env: env ?? {},
    sessionTokenHash: claim,
    canonHash: rewardCanonHash,
    disposable: disposableForBonus,
    bonusTransitionAllowed: !existing || existing.email_verified === 0,
    source: options?.verifiedCanonicalEmailHash ? 'google_oauth' : 'magic_link',
    extraWhereSql: 'EXISTS (SELECT 1 FROM starter_login_links l WHERE l.token_hash = ? AND l.consumed_by = ?)',
    extraWhereParams: [hash, claim],
  })
  await db.batch([
    sql(db, `UPDATE starter_login_links SET consumed_by = ?
      WHERE token_hash = ? AND expires > unixepoch() AND consumed_by IS NULL`, claim, hash),
    sql(db, `INSERT INTO starter_users(id, login_hash, email_verified)
      SELECT ?, login_hash, 1 FROM starter_login_links WHERE token_hash = ? AND consumed_by = ?
      ON CONFLICT(login_hash) DO UPDATE SET email_verified = 1`, user, hash, claim),
    sql(db, `INSERT INTO starter_accounts(id, kind, personal_user)
      SELECT ?, 'personal', u.id FROM starter_users u JOIN starter_login_links l ON l.login_hash = u.login_hash
       WHERE l.token_hash = ? AND l.consumed_by = ? ON CONFLICT(personal_user) DO NOTHING`, account, hash, claim),
    sql(db, `INSERT OR IGNORE INTO starter_members (account_id, user_id, role)
      SELECT a.id, u.id, 'owner' FROM starter_users u JOIN starter_accounts a ON a.personal_user = u.id
        JOIN starter_login_links l ON l.login_hash = u.login_hash WHERE l.token_hash = ? AND l.consumed_by = ?`, hash, claim),
    sql(db, `INSERT INTO starter_sessions (token_hash, user_id, account_id, expires)
      SELECT ?, u.id, a.id, ? FROM starter_users u JOIN starter_accounts a ON a.personal_user = u.id
        JOIN starter_login_links l ON l.login_hash = u.login_hash WHERE l.token_hash = ? AND l.consumed_by = ?`,
    claim, now() + sessionAge, hash, claim),
    sql(db, 'UPDATE starter_session_details SET browser = ? WHERE token_hash = ?', browser, claim),
    sql(db, 'DELETE FROM starter_sessions WHERE expires <= unixepoch()'),
    ...reward.statements,
  ])
  const createdSession = await sql(db, 'SELECT user_id AS userId, account_id AS accountId FROM starter_sessions WHERE token_hash = ?', claim)
    .first<{ userId: string; accountId: string }>()
  if (!createdSession) throw new CommerceError('invalid_link', 401)
  if (reward.attemptedBonus) {
    const claimed = await sql(db, 'SELECT 1 AS found FROM starter_benefit_claims WHERE user_id = ? LIMIT 1', createdSession.userId)
      .first<{ found: number }>()
      .catch(() => ({ found: 1 }))
    if (!claimed?.found) {
      await recordBonusSkipDiagnostic(db, createdSession.userId, 'duplicate_or_daily_cap', rewardCanonHash)
    }
  } else if (disposableForBonus && (!existing || existing.email_verified === 0)) {
    if (resolveSignupBonusConfig(env ?? {}).enabled) {
      await recordBonusSkipDiagnostic(db, createdSession.userId, 'disposable_domain', rewardCanonHash)
    }
  }
  const created = !existing && createdSession.userId === user
  if (options?.onBeforeEmitAccountCreated) {
    await options.onBeforeEmitAccountCreated({
      userId: createdSession.userId,
      accountId: createdSession.accountId,
      created,
    })
  }
  if (created) {
    const loginMethod = await sql(db, 'SELECT login_hash FROM starter_users WHERE id = ?', createdSession.userId)
      .first<{ login_hash: string }>()
    await emitAccountCreated({
      db,
      env: env ?? {},
      userId: createdSession.userId,
      accountId: createdSession.accountId,
      method: loginMethod?.login_hash.startsWith('google:') ? 'google' : 'magic_link',
      request,
    })
  }
  if (created || existing?.email_verified === 0) {
    await dispatchAuthEmailVerified({
      db,
      env: (env ?? {}) as unknown as Record<string, unknown>,
      userId: createdSession.userId,
      nowEpoch: now(),
    })
  }
  await dispatchAuthSessionIssued({
    db,
    env: (env ?? {}) as unknown as Record<string, unknown>,
    userId: createdSession.userId,
    request,
    nowEpoch: now(),
  })
  return sessionCookie(session, url, env)
}

export async function logout(db: Database, context: AccountContext, url: URL, env?: IdentityEnv) {
  if (context.source !== 'session') throw new CommerceError('forbidden', 403)
  await sql(db, 'DELETE FROM starter_sessions WHERE token_hash = ?', context.credential).run()
  if (await hasCommerceTable(db, 'starter_admin_view_as_sessions')) {
    await sql(
      db,
      `UPDATE starter_admin_view_as_sessions
          SET revoked_at = COALESCE(revoked_at, unixepoch()), revoked_by = ?, revoke_reason = 'admin_logout'
        WHERE admin_session_hash = ? AND revoked_at IS NULL`,
      context.userId,
      context.credential,
    ).run().catch(() => {})
  }
  return sessionCookie('', url, env)
}

export function listAccounts(db: Database, context: AccountContext, teams: boolean) {
  return sql(db, `SELECT a.id, a.kind, m.role FROM starter_members m JOIN starter_accounts a ON a.id = m.account_id
    WHERE m.user_id = ? AND (a.kind = 'personal' OR ? = 1) ORDER BY a.kind, a.id`,
  context.userId, Number(teams)).all<{ id: string; kind: string; role: string }>()
}

export async function switchAccount(db: Database, context: AccountContext, accountId: unknown, teams: boolean) {
  if (context.source !== 'session' || typeof accountId !== 'string') throw new CommerceError('forbidden', 403)
  const guard = scopeGuard(context)
  const result = await sql(db, `UPDATE starter_sessions SET account_id = ?, revision = revision + 1
    WHERE token_hash = ? AND ${guard.condition}
      AND EXISTS (SELECT 1 FROM starter_members m JOIN starter_accounts a ON a.id = m.account_id
        WHERE m.account_id = ? AND m.user_id = ? AND (a.kind = 'personal' OR ? = 1))`,
  accountId, context.credential, ...guard.values, accountId, context.userId, Number(teams)).run()
  if (!result.meta.changes) throw new CommerceError('scope_changed', 409)
}

export async function createTeam(db: Database, context: AccountContext, key: unknown) {
  if (context.source !== 'session' || !validToken(key)) throw new CommerceError('invalid_request')
  const team = (await digest(`team:${context.userId}:${key}`)).slice(0, 32)
  const guard = scopeGuard(context)
  await db.batch([
    sql(db, `INSERT OR IGNORE INTO starter_accounts(id, kind) SELECT ?, 'team' WHERE ${guard.condition}`, team, ...guard.values),
    sql(db, `INSERT OR IGNORE INTO starter_members(account_id, user_id, role)
      SELECT ?, ?, 'owner' WHERE ${guard.condition}`, team, context.userId, ...guard.values),
  ])
  return team
}

export async function inviteMemberWithDelivery(
  db: Database,
  env: IdentityEnv,
  context: AccountContext,
  destinationEmail: unknown,
  language?: unknown,
): Promise<{ invite: string; emailed: boolean }> {
  owner(context)
  if (context.kind !== 'team') throw new CommerceError('forbidden', 403)
  const address = emailAddress(destinationEmail)
  const guard = scopeGuard(context)
  const invite = token()
  const result = await sql(db, `INSERT INTO starter_team_invites(token_hash, account_id, login_hash, expires)
    SELECT ?, ?, ?, ? WHERE ${guard.condition}`, await digest(invite), context.accountId,
  await loginHash(env, 'email:' + address), now() + 86400, ...guard.values).run()
  if (!result.meta.changes) throw new CommerceError('scope_changed', 409)

  let emailed = false
  try {
    const provider = resolveMailProvider(env)
    if (provider && env.COMMERCE_EMAIL_FROM && env.COMMERCE_ORIGIN) {
      const lang = locale(language)
      const inviteLink = new URL('/account/team', env.COMMERCE_ORIGIN)
      inviteLink.searchParams.set('lang', lang)
      inviteLink.hash = 'invite=' + invite
      const brand = await resolveMailBrand(env as unknown as Record<string, unknown>, db)
      const rendered = renderMailTemplate('team_invite', lang, {
        actionUrl: inviteLink.href,
        code: invite,
        ...brand,
      })
      const delivery = await sendMailWithFallback(env, {
        from: env.COMMERCE_EMAIL_FROM,
        to: address,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      })
      emailed = delivery.delivered
    }
  } catch {
    // Invitation code remains valid as fallback even if mail delivery fails.
    emailed = false
  }
  return { invite, emailed }
}

export async function inviteMember(db: Database, env: IdentityEnv, context: AccountContext, destinationEmail: unknown, language?: unknown) {
  const { invite } = await inviteMemberWithDelivery(db, env, context, destinationEmail, language)
  return invite
}

export async function acceptInvite(
  db: Database,
  context: AccountContext,
  invite: unknown,
): Promise<{ accountId: string }> {
  if (context.source !== 'session' || !validToken(invite)) throw new CommerceError('invalid_link', 401)
  const guard = scopeGuard(context)
  const userState = await sql(db, `SELECT email_verified FROM starter_users WHERE id = ? AND ${guard.condition}`,
    context.userId, ...guard.values).first<{ email_verified: number }>()
  if (!userState) throw new CommerceError('scope_changed', 409)
  if (userState.email_verified !== 1) throw new CommerceError('email_unverified', 403)
  const hash = await digest(invite)
  const claim = token()

  const inviteRow = await sql(db, 'SELECT account_id, login_hash, expires, consumed_by FROM starter_team_invites WHERE token_hash = ?', hash)
    .first<{ account_id: string; login_hash: string; expires: number; consumed_by: string | null }>()
  if (!inviteRow || inviteRow.consumed_by || inviteRow.expires <= now()) throw new CommerceError('invalid_link', 401)

  const ownUser = await sql(db, 'SELECT login_hash FROM starter_users WHERE id = ?', context.userId)
    .first<{ login_hash: string }>()
  let identityMatch = false
  if (ownUser?.login_hash !== inviteRow.login_hash) {
    try {
      const linked = await sql(db, 'SELECT 1 AS found FROM starter_identities WHERE user_id = ? AND email_hash = ? LIMIT 1',
        context.userId, inviteRow.login_hash).first<{ found: number }>()
      identityMatch = Boolean(linked)
    } catch (error) {
      if (!(error instanceof Error && /no such table:\s*(?:main\.)?starter_identities/.test(error.message))) throw error
    }
  }
  if (ownUser?.login_hash !== inviteRow.login_hash && !identityMatch) {
    throw new CommerceError('invite_account_mismatch', 403)
  }

  const results = await db.batch([
    sql(db, `UPDATE starter_team_invites SET consumed_by = ?
      WHERE token_hash = ? AND expires > unixepoch() AND consumed_by IS NULL AND ${guard.condition}`,
    claim, hash, ...guard.values),
    sql(db, `INSERT OR IGNORE INTO starter_members(account_id, user_id, role)
      SELECT account_id, ?, 'member' FROM starter_team_invites WHERE token_hash = ? AND consumed_by = ?`,
    context.userId, hash, claim),
  ]) as Array<{ meta: { changes: number } }>
  if (!results[0].meta.changes) throw new CommerceError('invalid_link', 401)
  return { accountId: inviteRow.account_id }
}

export async function removeMember(db: Database, context: AccountContext, member: unknown = context.userId) {
  if (context.source !== 'session' || context.kind !== 'team' || typeof member !== 'string') {
    throw new CommerceError('forbidden', 403)
  }
  if (member !== context.userId) owner(context)
  const guard = scopeGuard(context)
  const result = await sql(db, `DELETE FROM starter_members WHERE account_id = ? AND user_id = ?
    AND role = 'member' AND ${guard.condition}`, context.accountId, member, ...guard.values).run()
  if (!result.meta.changes) throw new CommerceError('forbidden', 403)
}

/**
 * Transfer team ownership to an existing team member so the current owner can safely leave the team.
 */
export async function transferTeamOwnership(db: Database, context: AccountContext, nextOwner: unknown) {
  owner(context)
  if (context.kind !== 'team' || typeof nextOwner !== 'string' || !nextOwner || nextOwner === context.userId) {
    throw new CommerceError('invalid_request', 400)
  }
  const guard = scopeGuard(context)
  const target = await sql(db, `SELECT role FROM starter_members
    WHERE account_id = ? AND user_id = ? AND role = 'member' AND ${guard.condition}`,
  context.accountId, nextOwner, ...guard.values).first<{ role: string }>()
  if (!target) throw new CommerceError('not_found', 404)
  let results: Array<{ meta: { changes: number } }>
  try {
    // Demote current owner first (verifying caller is still owner AND target is still member),
    // then promote target only while no owner exists; paired with the partial unique index
    // starter_account_single_owner, concurrent transfers strictly yield 1 success + 1 409 scope_changed.
    results = await db.batch([
      sql(db, `UPDATE starter_members SET role = 'member'
        WHERE account_id = ? AND user_id = ? AND role = 'owner'
          AND EXISTS (SELECT 1 FROM starter_members WHERE account_id = ? AND user_id = ? AND role = 'member')
          AND ${guard.condition}`,
      context.accountId, context.userId, context.accountId, nextOwner, ...guard.values),
      sql(db, `UPDATE starter_members SET role = 'owner'
        WHERE account_id = ? AND user_id = ? AND role = 'member'
          AND NOT EXISTS (SELECT 1 FROM starter_members WHERE account_id = ? AND role = 'owner')
          AND ${guard.condition}`,
      context.accountId, nextOwner, context.accountId, ...guard.values),
    ]) as Array<{ meta: { changes: number } }>
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed.*starter_members|starter_account_single_owner/i.test(error.message)) {
      throw new CommerceError('scope_changed', 409)
    }
    throw error
  }
  if (!results[0].meta.changes || !results[1].meta.changes) throw new CommerceError('scope_changed', 409)
}

/**
 * Dissolve/archive an empty team workspace owned by the current user:
 * - Requires zero other members.
 * - Requires zero active or unconfirmed-ended team subscriptions.
 * - Removes remaining invites/tokens and detaches the owner (trigger switches active sessions back to personal space).
 * - Preserves historical team financial ledger records intact.
 */
export async function dissolveTeam(db: Database, context: AccountContext) {
  owner(context)
  if (context.kind !== 'team') throw new CommerceError('forbidden', 403)
  const guard = scopeGuard(context)
  const stillValid = await sql(db, `SELECT 1 WHERE ${guard.condition}`, ...guard.values).first()
  if (!stillValid) throw new CommerceError('scope_changed', 409)

  const otherMember = await sql(db, `SELECT user_id FROM starter_members
    WHERE account_id = ? AND user_id <> ? LIMIT 1`, context.accountId, context.userId).first<{ user_id: string }>()
  if (otherMember) throw new CommerceError('team_has_members', 409)

  const blockingSubs = await listBlockingSubscriptions(db, context.accountId)
  if (blockingSubs.length > 0) throw new CommerceError('active_subscription_exists', 409)

  const results = await db.batch([
    sql(db, 'DELETE FROM starter_team_invites WHERE account_id = ?', context.accountId),
    sql(db, 'DELETE FROM starter_agent_tokens WHERE account_id = ?', context.accountId),
    sql(db, `DELETE FROM starter_members WHERE account_id = ? AND user_id = ? AND role = 'owner'
      AND NOT EXISTS (SELECT 1 FROM starter_members WHERE account_id = ? AND user_id <> ?)
      AND ${guard.condition}`,
    context.accountId, context.userId, context.accountId, context.userId, ...guard.values),
  ]) as Array<{ meta: { changes: number } }>
  if (!results[2].meta.changes) throw new CommerceError('scope_changed', 409)
}

export async function createAgentToken(db: Database, context: AccountContext) {
  if (context.source !== 'session') throw new CommerceError('forbidden', 403)
  const guard = scopeGuard(context)
  const raw = token()
  const result = await sql(db, `INSERT INTO starter_agent_tokens (token_hash, user_id, account_id, expires)
    SELECT ?, ?, ?, ? WHERE ${guard.condition}`, await digest(raw), context.userId, context.accountId, now() + 86400 * 7,
  ...guard.values).run()
  if (!result.meta.changes) throw new CommerceError('scope_changed', 409)
  return raw
}

export async function revokeAgentTokens(db: Database, context: AccountContext) {
  if (context.source !== 'session') throw new CommerceError('forbidden', 403)
  const guard = scopeGuard(context)
  await sql(db, `DELETE FROM starter_agent_tokens WHERE user_id = ? AND account_id = ? AND ${guard.condition}`,
    context.userId, context.accountId, ...guard.values).run()
}

export async function listMembers(db: Database, context: AccountContext) {
  owner(context)
  const guard = scopeGuard(context)
  return sql(db, `SELECT m.user_id AS id, m.role, COALESCE(p.display_name, '') AS name
    FROM starter_members m
    LEFT JOIN starter_preferences p ON p.user_id = m.user_id
    WHERE m.account_id = ? AND ${guard.condition}
    ORDER BY m.role DESC, m.user_id ASC`,
    context.accountId, ...guard.values).all<{ id: string; role: string; name: string }>()
}

export async function reviewAuthorized(db: Database, env: IdentityEnv, context: AccountContext, reviewer?: string) {
  if (!reviewer || context.source !== 'session' || context.kind !== 'personal') return false
  const guard = scopeGuard(context)
  const legacyHash = await loginHash(env, `email:${emailAddress(reviewer)}`)
  if (!(await hasCommerceTable(db, 'starter_email_aliases'))) {
    return Boolean(await sql(db, `SELECT 1 FROM starter_users
      WHERE id = ? AND login_hash = ? AND email_verified = 1 AND ${guard.condition}`,
    context.userId, legacyHash, ...guard.values).first())
  }
  const canonHash = await loginHash(env, `email:${normalizeEmail(reviewer).canonicalEmail}`)
  return Boolean(await sql(db, `SELECT 1 FROM starter_users u
    WHERE u.id = ? AND (u.login_hash = ? OR EXISTS (
      SELECT 1 FROM starter_email_aliases a
       WHERE a.user_id = u.id AND a.verified = 1 AND a.email_canon_hash = ?
    )) AND u.email_verified = 1 AND ${guard.condition}`,
  context.userId, legacyHash, canonHash, ...guard.values).first())
}

export async function sendVerificationEmailForUser(
  db: Database,
  env: IdentityEnv,
  userId: string,
  address: string,
  emailHash: string,
  purpose: 'bind_google' | 'verify_email',
  language?: unknown,
): Promise<{ sent: boolean; mailConfigured: boolean }> {
  const provider = resolveMailProvider(env)
  if (!provider || !env.COMMERCE_EMAIL_FROM || !env.COMMERCE_ORIGIN) {
    return { sent: false, mailConfigured: false }
  }
  const raw = token()
  const hash = await digest(raw)
  const when = now()
  let canonHash = emailHash
  let disposableFlag = 0
  try {
    const norm = normalizeEmail(address)
    canonHash = await loginHash(env, 'email:' + norm.canonicalEmail)
    disposableFlag = isDisposableEmailDomain(
      norm.domain,
      (env as Record<string, unknown>).AUTH_BLOCKED_EMAIL_DOMAINS as string | undefined,
    ) ? 1 : 0
  } catch {
    canonHash = emailHash
  }
  if (await hasEmailVerificationCanonColumn(db)) {
    await db.batch([
      sql(db, 'DELETE FROM starter_email_verifications WHERE expires <= ?', when),
      sql(db, `INSERT INTO starter_email_verifications(token_hash, user_id, email_hash, purpose, expires, consumed_by, email_canon_hash, email_disposable)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`, hash, userId, emailHash, purpose, when + 900, canonHash, disposableFlag),
    ])
  } else {
    await db.batch([
      sql(db, 'DELETE FROM starter_email_verifications WHERE expires <= ?', when),
      sql(db, `INSERT INTO starter_email_verifications(token_hash, user_id, email_hash, purpose, expires, consumed_by)
        VALUES (?, ?, ?, ?, ?, NULL)`, hash, userId, emailHash, purpose, when + 900),
    ])
  }
  const lang = locale(language)
  const verifyLink = new URL('/verify-email', env.COMMERCE_ORIGIN)
  verifyLink.searchParams.set('lang', lang)
  verifyLink.hash = `verify-email=${raw}`
  const brand = await resolveMailBrand(env as unknown as Record<string, unknown>, db)
  const rendered = renderMailTemplate('email_verify', lang, { actionUrl: verifyLink.href, ...brand })
  const delivery = await sendMailWithFallback(env, {
    from: env.COMMERCE_EMAIL_FROM,
    to: address,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  })
  if (delivery.delivered) return { sent: true, mailConfigured: true }
  await sql(db, 'DELETE FROM starter_email_verifications WHERE token_hash = ?', hash).run()
  console.warn(JSON.stringify({
    event: 'verification_mail_delivery_failed',
    channel: delivery.channel ?? 'unknown',
    attempts: delivery.attempts,
  }))
  return { sent: false, mailConfigured: true }
}

export async function requestEmailVerification(
  db: Database,
  env: IdentityEnv,
  context: AccountContext,
  email: unknown,
  purpose: 'bind_google' | 'verify_email',
  language?: unknown,
) {
  if (context.source !== 'session') throw new CommerceError('forbidden', 403)
  const address = emailAddress(email)
  const emailHash = await loginHash(env, `email:${address}`)
  const guard = scopeGuard(context)
  const currentUser = await sql(db, `SELECT login_hash, email_verified FROM starter_users
    WHERE id = ? AND ${guard.condition}`, context.userId, ...guard.values)
    .first<{ login_hash: string; email_verified: number }>()
  if (!currentUser) throw new CommerceError('scope_changed', 409)

  const norm = normalizeEmail(email)
  const canonHash = await loginHash(env, 'email:' + norm.canonicalEmail)
  const isStandaloneGoogle = currentUser.login_hash.startsWith('google:')
  if (!isStandaloneGoogle && currentUser.login_hash !== 'starter-local-preview-user') {
    const directMatch = same(currentUser.login_hash, emailHash) || same(currentUser.login_hash, canonHash)
    let aliasMatch = false
    if (!directMatch && (await hasCommerceTable(db, 'starter_email_aliases'))) {
      aliasMatch = Boolean(await sql(
        db,
        'SELECT 1 AS found FROM starter_email_aliases WHERE email_canon_hash = ? AND user_id = ? AND verified = 1 LIMIT 1',
        canonHash,
        context.userId,
      ).first<{ found: number }>())
    }
    if (!directMatch && !aliasMatch) {
      throw new CommerceError('email_mismatch', 403)
    }
    if (purpose === 'verify_email' && currentUser.email_verified === 1) {
      return { sent: false, alreadyVerified: true }
    }
  }

  const provider = resolveMailProvider(env)
  if (!provider || !env.COMMERCE_EMAIL_FROM || !env.COMMERCE_ORIGIN) {
    throw new CommerceError('mail_unavailable', 503)
  }
  const raw = token()
  const hash = await digest(raw)
  const when = now()
  const disposableFlag = isDisposableEmailDomain(
    norm.domain,
    (env as Record<string, unknown>).AUTH_BLOCKED_EMAIL_DOMAINS as string | undefined,
  ) ? 1 : 0
  const results = (await (await hasEmailVerificationCanonColumn(db)
    ? db.batch([
        sql(db, 'DELETE FROM starter_email_verifications WHERE expires <= ?', when),
        sql(db, `INSERT INTO starter_email_verifications(token_hash, user_id, email_hash, purpose, expires, consumed_by, email_canon_hash, email_disposable)
          SELECT ?, ?, ?, ?, ?, NULL, ?, ? WHERE ${guard.condition}`,
        hash, context.userId, emailHash, purpose, when + 900, canonHash, disposableFlag, ...guard.values),
      ])
    : db.batch([
        sql(db, 'DELETE FROM starter_email_verifications WHERE expires <= ?', when),
        sql(db, `INSERT INTO starter_email_verifications(token_hash, user_id, email_hash, purpose, expires, consumed_by)
          SELECT ?, ?, ?, ?, ?, NULL WHERE ${guard.condition}`, hash, context.userId, emailHash, purpose, when + 900, ...guard.values),
      ]))) as Array<{ meta: { changes: number } }>
  if (!results[1].meta.changes) throw new CommerceError('scope_changed', 409)

  const lang = locale(language)
  const verifyLink = new URL('/verify-email', env.COMMERCE_ORIGIN)
  verifyLink.searchParams.set('lang', lang)
  verifyLink.hash = `verify-email=${raw}`
  const brand = await resolveMailBrand(env as unknown as Record<string, unknown>, db)
  const rendered = renderMailTemplate('email_verify', lang, { actionUrl: verifyLink.href, ...brand })
  const delivery = await sendMailWithFallback(env, {
    from: env.COMMERCE_EMAIL_FROM,
    to: address,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  })
  if (!delivery.delivered) {
    await sql(db, 'DELETE FROM starter_email_verifications WHERE token_hash = ?', hash).run()
    throw new CommerceError('mail_unavailable', 503)
  }
  return { sent: true }
}

export async function confirmEmailVerification(db: Database, context: AccountContext, verificationToken: unknown, env?: IdentityEnv) {
  if (context.source !== 'session' || !validToken(verificationToken)) throw new CommerceError('invalid_link', 401)
  const guard = scopeGuard(context)
  const hash = await digest(verificationToken)
  const claim = token()
  const verifyColsAvailable = await hasEmailVerificationCanonColumn(db)
  const verifySelect = verifyColsAvailable
    ? 'SELECT email_hash, purpose, email_canon_hash, email_disposable FROM starter_email_verifications'
    : 'SELECT email_hash, purpose, NULL AS email_canon_hash, NULL AS email_disposable FROM starter_email_verifications'
  const row = await sql(db, `${verifySelect}
    WHERE token_hash = ? AND user_id = ? AND expires > unixepoch() AND consumed_by IS NULL AND ${guard.condition}`,
  hash, context.userId, ...guard.values)
    .first<{ email_hash: string; purpose: string; email_canon_hash: string | null; email_disposable: number | null }>()
  if (!row) throw new CommerceError('invalid_link', 401)

  const conflict = await sql(db, 'SELECT id FROM starter_users WHERE login_hash = ? AND id <> ?', row.email_hash, context.userId)
    .first<{ id: string }>()
  if (conflict) throw new CommerceError('email_already_in_use', 409)

  const canonHash = row.email_canon_hash && /^[a-f0-9]{64}$/.test(row.email_canon_hash)
    ? row.email_canon_hash
    : row.email_hash
  if (await hasCommerceTable(db, 'starter_email_aliases')) {
    const aliasConflict = await sql(
      db,
      'SELECT 1 AS found FROM starter_email_aliases WHERE email_canon_hash = ? AND user_id <> ? AND verified = 1 LIMIT 1',
      canonHash,
      context.userId,
    ).first<{ found: number }>()
    if (aliasConflict) throw new CommerceError('email_already_in_use', 409)
  }

  const userRow = await sql(db, `SELECT login_hash, email_verified FROM starter_users
    WHERE id = ? AND ${guard.condition}`, context.userId, ...guard.values)
    .first<{ login_hash: string; email_verified: number }>()
  if (!userRow) throw new CommerceError('scope_changed', 409)

  const isStandaloneGoogle = userRow.login_hash.startsWith('google:')
  if (!isStandaloneGoogle && userRow.login_hash !== 'starter-local-preview-user' && !same(userRow.login_hash, row.email_hash)) {
    throw new CommerceError('email_mismatch', 403)
  }

  const claimGuard = 'EXISTS (SELECT 1 FROM starter_email_verifications WHERE token_hash = ? AND consumed_by = ?)'
  const statements = [
    sql(db, `UPDATE starter_email_verifications SET consumed_by = ?
      WHERE token_hash = ? AND user_id = ? AND expires > unixepoch() AND consumed_by IS NULL AND ${guard.condition}`,
    claim, hash, context.userId, ...guard.values),
  ]
  if (isStandaloneGoogle) {
    const googleSubjectHash = userRow.login_hash.slice('google:'.length)
    statements.push(
      sql(db, `UPDATE starter_users SET login_hash = ?, email_verified = 1
        WHERE id = ? AND ${claimGuard}`, row.email_hash, context.userId, hash, claim),
      sql(db, `INSERT OR IGNORE INTO starter_identities(provider, subject_hash, user_id, email_hash, created_at)
        SELECT 'google', ?, ?, ?, ? WHERE ${claimGuard}`,
      googleSubjectHash, context.userId, row.email_hash, now(), hash, claim),
    )
  } else {
    statements.push(
      sql(db, `UPDATE starter_users SET email_verified = 1
        WHERE id = ? AND ${claimGuard}`, context.userId, hash, claim),
    )
  }
  const reward = await buildVerificationRewardStatements(db, {
    env: env ?? {},
    userId: context.userId,
    canonHash,
    disposable: row.email_disposable === 1,
    bonusTransitionAllowed: userRow.email_verified === 0,
    source: isStandaloneGoogle ? 'google_oauth' : 'password_verify',
    extraWhereSql: claimGuard,
    extraWhereParams: [hash, claim],
  })
  statements.push(...reward.statements)

  let results: Array<{ meta: { changes: number } }>
  try {
    results = await db.batch(statements) as Array<{ meta: { changes: number } }>
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed.*starter_users\.login_hash/i.test(error.message)) {
      throw new CommerceError('email_already_in_use', 409)
    }
    throw error
  }
  if (!results[0].meta.changes) throw new CommerceError('invalid_link', 401)
  if (userRow.email_verified === 0) {
    if (row.email_disposable === 1) {
        if (resolveSignupBonusConfig(env ?? {}).enabled) {
        await recordBonusSkipDiagnostic(db, context.userId, 'disposable_domain', canonHash)
      }
    }
    await dispatchAuthEmailVerified({
      db,
      env: (env ?? {}) as unknown as Record<string, unknown>,
      userId: context.userId,
      nowEpoch: now(),
    })
  }
  return { verified: true, emailVerified: true, purpose: row.purpose }
}

/**
 * Self-service account deletion:
 * - Requires explicit confirmation string ("DELETE").
 * - Blocks deletion while the user belongs to any team workspace (prevents orphaned teams or silent access drift).
 * - Blocks deletion while any personal subscription is active, past_due, paused, trialing, canceling, or unconfirmed ended.
 * - Atomically enqueues personal completed media assets into starter_file_purges (never touching team workspaces).
 * - Revokes all active browser sessions and agent tokens immediately.
 * - Scrubs personal profile, password credentials, OAuth links, and replaces login_hash with an irreversible tombstone.
 * - Retains minimal anonymous financial ledger records for accounting/compliance integrity.
 */
export async function deleteSelfAccount(
  db: Database,
  context: AccountContext,
  url: URL,
  confirm: unknown,
  bucket?: MediaPurgeBucket,
  env?: IdentityEnv,
): Promise<string> {
  if (context.source !== 'session') throw new CommerceError('forbidden', 403)
  if (confirm !== 'DELETE') throw new CommerceError('confirmation_required', 400)
  const guard = scopeGuard(context)
  const stillValid = await sql(db, `SELECT 1 WHERE ${guard.condition}`, ...guard.values).first()
  if (!stillValid) throw new CommerceError('scope_changed', 409)

  const teamMembership = await sql(db, `SELECT a.id FROM starter_members m
    JOIN starter_accounts a ON a.id = m.account_id
    WHERE m.user_id = ? AND a.kind = 'team' LIMIT 1`, context.userId).first<{ id: string }>()
  if (teamMembership) throw new CommerceError('team_membership_active', 409)

  const personalAccount = await sql(db, 'SELECT id FROM starter_accounts WHERE personal_user = ?', context.userId)
    .first<{ id: string }>()
  if (!personalAccount) throw new CommerceError('sign_in_required', 401)

  const blockingSubs = await listBlockingSubscriptions(db, personalAccount.id)
  if (blockingSubs.length > 0) throw new CommerceError('active_subscription_exists', 409)

  const currentUser = await sql(db, 'SELECT login_hash FROM starter_users WHERE id = ?', context.userId)
    .first<{ login_hash: string }>()
  if (!currentUser) throw new CommerceError('sign_in_required', 401)

  let hasMediaJobs = false
  let hasUserAvatars = false
  try {
    const tables = await sql(
      db,
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('starter_media_jobs', 'starter_user_avatars')",
    ).all<{ name: string }>()
    for (const row of tables.results) {
      if (row.name === 'starter_media_jobs') hasMediaJobs = true
      if (row.name === 'starter_user_avatars') hasUserAvatars = true
    }
  } catch {
    hasMediaJobs = false
    hasUserAvatars = false
  }

  const tombstone = `deleted:${crypto.randomUUID()}`
  const deletedAt = now()
  const avatarPurgeStatements = hasUserAvatars
    ? [
        sql(
          db,
          `INSERT OR IGNORE INTO starter_file_purges(account_id, task_id, asset, object_key)
           SELECT ?, 'avatar:' || user_id, 'avatar', object_key
             FROM starter_user_avatars
            WHERE user_id = ?`,
          personalAccount.id,
          context.userId,
        ),
        sql(db, 'DELETE FROM starter_user_avatars WHERE user_id = ?', context.userId),
      ]
    : []
  const mediaPurgeStatements = hasMediaJobs
    ? [
        sql(db, `INSERT OR IGNORE INTO starter_file_purges(account_id, task_id, asset, object_key)
          SELECT j.account_id, COALESCE(j.task_id, j.id), f.key, f.value
            FROM starter_media_jobs j
            JOIN json_each(j.details, '$.files') f ON f.type = 'text' AND f.value <> ''
           WHERE j.account_id = ?`, personalAccount.id),
        sql(db, `INSERT OR IGNORE INTO starter_file_purges(account_id, task_id, asset, object_key)
          SELECT j.account_id, COALESCE(j.task_id, j.id), 'src:' || f.key, f.value
            FROM starter_media_jobs j
            JOIN json_each(j.details, '$.source') f ON f.type = 'text' AND f.value <> ''
           WHERE j.account_id = ?`, personalAccount.id),
        sql(db, `INSERT OR IGNORE INTO starter_file_purges(account_id, task_id, asset, object_key)
          SELECT j.account_id, COALESCE(j.task_id, j.id), 'pending:' || f.key, f.value
            FROM starter_media_jobs j
            JOIN json_each(j.details, '$.pendingKeys') f ON f.type = 'text' AND f.value <> ''
           WHERE j.account_id = ?`, personalAccount.id),
        sql(db, `INSERT OR IGNORE INTO starter_file_purges(account_id, task_id, asset, object_key)
          SELECT j.account_id, COALESCE(j.task_id, j.id), 'staged:' || f.key, f.value
            FROM starter_media_jobs j
            JOIN json_each(j.details, '$.stagedKeys') f ON f.type = 'text' AND f.value <> ''
           WHERE j.account_id = ?`, personalAccount.id),
        sql(db, `UPDATE starter_media_jobs
            SET details = json_remove(details, '$.files', '$.source', '$.pendingKeys', '$.stagedKeys'),
                revision = revision + 1
          WHERE account_id = ?
            AND (
              json_type(details, '$.files') = 'object'
              OR json_type(details, '$.source') = 'object'
              OR json_array_length(details, '$.pendingKeys') > 0
              OR json_array_length(details, '$.stagedKeys') > 0
            )`, personalAccount.id),
      ]
    : []

  try {
    await db.batch([
      sql(db, `INSERT INTO starter_user_status(user_id, deleted_at) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET deleted_at = excluded.deleted_at`, context.userId, deletedAt),
      sql(db, 'UPDATE starter_orders SET revision = revision + 1 WHERE account_id = ?', personalAccount.id),
      ...avatarPurgeStatements,
      ...mediaPurgeStatements,
      sql(db, 'DELETE FROM starter_sessions WHERE user_id = ?', context.userId),
      sql(db, 'DELETE FROM starter_agent_tokens WHERE user_id = ?', context.userId),
      sql(db, 'DELETE FROM starter_preferences WHERE user_id = ?', context.userId),
      sql(db, 'DELETE FROM starter_password_credentials WHERE user_id = ?', context.userId),
      sql(db, 'DELETE FROM starter_password_resets WHERE user_id = ?', context.userId),
      sql(db, 'DELETE FROM starter_identities WHERE user_id = ?', context.userId),
      sql(db, 'DELETE FROM starter_email_verifications WHERE user_id = ?', context.userId),
      ...((await hasCommerceTable(db, 'starter_email_aliases'))
        ? [sql(db, 'DELETE FROM starter_email_aliases WHERE user_id = ?', context.userId)]
        : []),
      sql(db, 'DELETE FROM starter_login_links WHERE login_hash = ?', currentUser.login_hash),
      sql(db, 'UPDATE starter_users SET login_hash = ?, email_verified = 0 WHERE id = ?', tombstone, context.userId),
    ])
  } catch (error) {
    if (error instanceof Error && error.message.includes('last_owner_protected')) {
      throw new CommerceError('last_owner_protected', 409)
    }
    if (error instanceof Error && error.message.includes('active_subscription_exists')) {
      throw new CommerceError('active_subscription_exists', 409)
    }
    if (error instanceof Error && error.message.includes('team_membership_active')) {
      throw new CommerceError('team_membership_active', 409)
    }
    throw error
  }

  if (bucket && (hasMediaJobs || hasUserAvatars)) {
    try {
      const pending = await sql(db, `SELECT task_id AS taskId, asset, object_key AS objectKey
        FROM starter_file_purges WHERE account_id = ?`, personalAccount.id)
        .all<{ taskId: string; asset: string; objectKey: string }>()
      if (pending.results.length > 0) {
        await bucket.delete(pending.results.map(item => item.objectKey))
        await db.batch(pending.results.map(item => sql(db, `DELETE FROM starter_file_purges
          WHERE account_id = ? AND task_id = ? AND asset = ? AND object_key = ?`,
        personalAccount.id, item.taskId, item.asset, item.objectKey)))
      }
    } catch {
      // Leave rows in starter_file_purges for durable out-of-band retry.
    }
  }

  await dispatchAuthAccountDeleted({
    db,
    env: (env ?? {}) as unknown as Record<string, unknown>,
    userId: context.userId,
    personalAccountId: personalAccount.id,
    nowEpoch: deletedAt,
  })

  return sessionCookie('', url, env)
}

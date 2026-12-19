import type { IdentityEnv } from './accounts.ts'
import { bytes, hex, sql, type Database, type Statement } from './db.ts'
import { emailAliasNormalizationEnabled, isDisposableEmailDomain, normalizeEmail, type NormalizedEmail } from './email-normalize.ts'

async function loginHashForSubject(env: IdentityEnv, subject: string): Promise<string> {
  const secret = env.COMMERCE_AUTH_SECRET ?? ''
  const key = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, bytes(subject)))
}

export const SIGNUP_BENEFIT_CODE = 'signup_bonus_v1'

interface TableCacheEntry {
  exists: boolean
  expiresAt: number
}
const tableCache = new WeakMap<object, Map<string, TableCacheEntry>>()

export async function hasLoginLinkCanonColumns(db: Database): Promise<boolean> {
  try {
    const res = await sql(db, 'PRAGMA table_info(starter_login_links)').all<{ name: string }>()
    return res.results.some(col => col.name === 'email_canon_hash')
  } catch {
    return false
  }
}

export async function hasEmailVerificationCanonColumn(db: Database): Promise<boolean> {
  try {
    const res = await sql(db, 'PRAGMA table_info(starter_email_verifications)').all<{ name: string }>()
    return res.results.some(col => col.name === 'email_canon_hash') && res.results.some(col => col.name === 'email_disposable')
  } catch {
    return false
  }
}

/** Cached sqlite_schema existence check so rolling deployments never crash before 0012 is applied. */
export async function hasCommerceTable(db: Database, table: string): Promise<boolean> {
  let map = tableCache.get(db as unknown as object)
  if (!map) {
    map = new Map()
    tableCache.set(db as unknown as object, map)
  }
  const cached = map.get(table)
  if (cached && cached.expiresAt > Date.now()) return cached.exists
  let exists = false
  try {
    const row = await sql(db, "SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?", table)
      .first<{ found: number }>()
    exists = Boolean(row?.found)
  } catch {
    exists = false
  }
  map.set(table, { exists, expiresAt: Date.now() + 15_000 })
  return exists
}

export interface EmailIdentityResolution extends NormalizedEmail {
  userId: string | null
  via: 'legacy' | 'alias' | 'canonical_login' | null
  legacyHash: string
  canonHash: string
}

/**
 * Legacy-safe two-step email user lookup:
 * 1. Exact legacy login_hash short-circuit (never rewrites starter_users.login_hash, never IN(...) random match).
 * 2. Only when step 1 misses AND EMAIL_ALIAS_NORMALIZATION_ENABLED !== 'false':
 *    look up verified starter_email_aliases canonical hash, then canonical login_hash fallback.
 */
export async function resolveEmailUserIdentity(
  db: Database,
  env: IdentityEnv,
  emailInput: unknown,
): Promise<EmailIdentityResolution> {
  const norm = normalizeEmail(emailInput)
  const legacyHash = await loginHashForSubject(env, 'email:' + norm.deliveryEmail)
  const canonHash = await loginHashForSubject(env, 'email:' + norm.canonicalEmail)
  const base = { ...norm, legacyHash, canonHash }

  const exact = await sql(db, 'SELECT id FROM starter_users WHERE login_hash = ?', legacyHash).first<{ id: string }>()
  if (exact?.id) return { ...base, userId: exact.id, via: 'legacy' }

  if (emailAliasNormalizationEnabled(env) && (await hasCommerceTable(db, 'starter_email_aliases'))) {
    const alias = await sql(
      db,
      `SELECT a.user_id AS id
         FROM starter_email_aliases a
         JOIN starter_users u ON u.id = a.user_id
         LEFT JOIN starter_user_status st ON st.user_id = u.id
        WHERE a.email_canon_hash = ? AND a.verified = 1
          AND u.login_hash NOT LIKE 'deleted:%'
          AND u.login_hash NOT LIKE 'merged:%'
          AND (st.deleted_at IS NULL)
        LIMIT 1`,
      canonHash,
    ).first<{ id: string }>()
    if (alias?.id) return { ...base, userId: alias.id, via: 'alias' }

    if (canonHash !== legacyHash) {
      const canonicalUser = await sql(db, 'SELECT id FROM starter_users WHERE login_hash = ?', canonHash)
        .first<{ id: string }>()
      if (canonicalUser?.id) return { ...base, userId: canonicalUser.id, via: 'canonical_login' }
    }
  }

  return { ...base, userId: null, via: null }
}

export interface SignupBonusConfig {
  enabled: boolean
  units: number
  expiryDays: number
  dailyCap: number
  blockedDomains: string
}

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw.trim())) return fallback
  const value = Number(raw.trim())
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback
}

export function resolveSignupBonusConfig(env: IdentityEnv): SignupBonusConfig {
  const envExtra = env as Record<string, unknown>
  const unitsRaw = typeof env.SIGNUP_BONUS_CREDITS === 'string'
    ? env.SIGNUP_BONUS_CREDITS
    : typeof env.SIGNUP_BONUS_UNITS === 'string'
      ? env.SIGNUP_BONUS_UNITS
      : typeof envExtra.COMMERCE_SIGNUP_BONUS_UNITS === 'string'
        ? envExtra.COMMERCE_SIGNUP_BONUS_UNITS as string
        : typeof envExtra.COMMERCE_SIGNUP_BONUS_CREDITS === 'string'
          ? envExtra.COMMERCE_SIGNUP_BONUS_CREDITS as string
          : undefined
  const units = boundedInt(unitsRaw, 20, 1, 100_000)
  const expiryDays = boundedInt(
    typeof env.SIGNUP_BONUS_EXPIRY_DAYS === 'string' ? env.SIGNUP_BONUS_EXPIRY_DAYS : undefined,
    30,
    1,
    3650,
  )
  const dailyCap = boundedInt(
    typeof env.SIGNUP_BONUS_DAILY_CAP === 'string' ? env.SIGNUP_BONUS_DAILY_CAP : undefined,
    200,
    1,
    1_000_000,
  )
  const demoLocked =
    env.OFFICIAL_DEMO === 'true' ||
    env.MEDIA_OWNER_MODE === 'true' ||
    env.TEST_PROTECTION === 'true' ||
    env.COMMERCE_LOCAL_PREVIEW === 'true' ||
    (globalThis as { __OFFICIAL_DEMO__?: boolean }).__OFFICIAL_DEMO__ === true
  const enabledFlag = typeof env.SIGNUP_BONUS_ENABLED === 'string'
    ? env.SIGNUP_BONUS_ENABLED
    : typeof envExtra.COMMERCE_SIGNUP_BONUS_ENABLED === 'string'
      ? envExtra.COMMERCE_SIGNUP_BONUS_ENABLED as string
      : undefined
  return {
    enabled: enabledFlag === 'true' && !demoLocked,
    units,
    expiryDays,
    dailyCap,
    blockedDomains: typeof env.AUTH_BLOCKED_EMAIL_DOMAINS === 'string' ? env.AUTH_BLOCKED_EMAIL_DOMAINS : '',
  }
}

export interface SignupBonusEligibility {
  eligible: boolean
  reason: string | null
  config: SignupBonusConfig
}

export function signupBonusEligibility(
  env: IdentityEnv,
  canonicalEmail: string | null | undefined,
  options?: { emailVerified?: boolean },
): SignupBonusEligibility {
  const config = resolveSignupBonusConfig(env)
  if (!config.enabled) return { eligible: false, reason: 'bonus_disabled', config }
  if (options?.emailVerified === false) return { eligible: false, reason: 'email_unverified', config }
  if (!canonicalEmail) return { eligible: false, reason: 'missing_canonical_email', config }
  if (isDisposableEmailDomain(canonicalEmail.split('@')[1] ?? '', config.blockedDomains)) {
    return { eligible: false, reason: 'disposable_domain', config }
  }
  return { eligible: true, reason: null, config }
}

export interface SignupBonusStatementInput {
  /** Bound target user id (when known before the batch runs). */
  userId?: string | null
  /** Bound session token hash resolving user_id inside the same batch (for magic-link redeemLogin). */
  sessionTokenHash?: string | null
  subjectHash: string
  units: number
  expiryDays: number
  dailyCap: number
  environment: 'test' | 'live'
  orderId: string
  chargeId: string
  /** Optional extra SQL predicate binding B1 to token consumption inside this same batch. */
  extraWhereSql?: string
  extraWhereParams?: (string | number)[]
}

/**
 * The 4 atomic WHERE EXISTS SQL statements for single-claim verified signup bonus.
 * B1 locks (benefit_code, subject_hash) + UNIQUE (benefit_code, user_id) with ON CONFLICT DO NOTHING
 * and enforces the UTC daily cap inside the serialized write transaction.
 * B2..B4 strictly match THIS call's exact claim tuple (order_id, charge_id) via WHERE EXISTS so losing
 * concurrent batches insert 0 orders, 0 charges, and 0 credit batches (0 grant ledger rows).
 */
export function signupBonusSqlStatements(input: SignupBonusStatementInput): Array<{
  sql: string
  params: (string | number)[]
}> {
  const userMatch = input.userId
    ? 'u.id = ?'
    : input.sessionTokenHash
      ? 'u.id = (SELECT s.user_id FROM starter_sessions s WHERE s.token_hash = ?)'
      : '0'
  const userBind = input.userId ?? input.sessionTokenHash ?? ''
  const dayStartSec = Math.floor(Date.now() / 1000 / 86400) * 86400
  const expiresOffset = input.expiryDays * 86400
  const claimTuple = `x.benefit_code = c.benefit_code AND x.subject_hash = c.subject_hash
            AND x.order_id = c.order_id AND x.charge_id = c.charge_id
            AND x.benefit_code = ? AND x.subject_hash = ? AND x.order_id = ? AND x.charge_id = ?`
  const claimParams: (string | number)[] = [
    SIGNUP_BENEFIT_CODE,
    input.subjectHash,
    input.orderId,
    input.chargeId,
  ]

  return [
    {
      sql: `INSERT INTO starter_benefit_claims(
        benefit_code, subject_hash, user_id, account_id, order_id, charge_id, units, created_at
      )
      SELECT ?, ?, u.id, pa.id, ?, ?, ?, unixepoch()
        FROM starter_users u
        JOIN starter_accounts pa ON pa.personal_user = u.id AND pa.kind = 'personal'
       WHERE ${userMatch}
         AND u.email_verified = 1
         AND u.login_hash NOT LIKE 'deleted:%'
         AND u.login_hash NOT LIKE 'merged:%'
         AND u.login_hash <> 'starter-local-preview-user'
         AND NOT EXISTS (
           SELECT 1 FROM starter_user_status st
            WHERE st.user_id = u.id
              AND (st.deleted_at IS NOT NULL
                   OR (st.banned_at IS NOT NULL AND (st.banned_until IS NULL OR st.banned_until > unixepoch())))
         )
         ${input.extraWhereSql ? `AND (${input.extraWhereSql})` : ''}
         AND (SELECT COUNT(*) FROM starter_benefit_claims bc
               WHERE bc.benefit_code = ? AND bc.created_at >= ?) < ?
      ON CONFLICT DO NOTHING`,
      params: [
        SIGNUP_BENEFIT_CODE,
        input.subjectHash,
        input.orderId,
        input.chargeId,
        input.units,
        userBind,
        ...(input.extraWhereParams ?? []),
        SIGNUP_BENEFIT_CODE,
        dayStartSec,
        input.dailyCap,
      ],
    },
    {
      sql: `INSERT INTO starter_orders(
        id, account_id, buyer_id, request_key, provider, environment, sku, product_ref,
        kind, units, minor_amount, currency, status, created
      )
      SELECT c.order_id, c.account_id, c.user_id, 'signup-bonus-' || c.charge_id, 'bonus', ?, 'signup-bonus', 'signup-bonus',
             'pack', c.units, 0, 'USD', 'paid', unixepoch()
        FROM starter_benefit_claims c
       WHERE EXISTS (
         SELECT 1 FROM starter_benefit_claims x
          WHERE ${claimTuple}
       )
      ON CONFLICT(id) DO NOTHING`,
      params: [input.environment, ...claimParams],
    },
    {
      sql: `INSERT INTO starter_charges(
        id, order_id, provider, environment, payment_ref, cycle_ref, minor_amount, currency, units
      )
      SELECT c.charge_id, c.order_id, 'bonus', ?, 'bonus-pay-' || c.charge_id, 'one', 0, 'USD', c.units
        FROM starter_benefit_claims c
       WHERE EXISTS (
         SELECT 1 FROM starter_benefit_claims x
          WHERE ${claimTuple}
       )
      ON CONFLICT(id) DO NOTHING`,
      params: [input.environment, ...claimParams],
    },
    {
      sql: `INSERT INTO starter_credit_batches(id, account_id, units, starts, expires)
      SELECT ch.id, o.account_id, ch.units, unixepoch(), unixepoch() + ?
        FROM starter_charges ch
        JOIN starter_orders o ON o.id = ch.order_id
       WHERE ch.id = ?
         AND EXISTS (
           SELECT 1 FROM starter_benefit_claims x
            WHERE x.benefit_code = ? AND x.subject_hash = ? AND x.charge_id = ch.id
         )`,
      params: [expiresOffset, input.chargeId, SIGNUP_BENEFIT_CODE, input.subjectHash],
    },
  ]
}

export async function signupBonusBatchStatements(
  db: Database,
  input: SignupBonusStatementInput | null,
): Promise<Statement[]> {
  if (!input || !(await hasCommerceTable(db, 'starter_benefit_claims'))) return []
  return signupBonusSqlStatements(input).map(stmt => sql(db, stmt.sql, ...stmt.params))
}

export interface VerificationRewardInput {
  env: IdentityEnv
  userId?: string | null
  sessionTokenHash?: string | null
  canonHash: string | null | undefined
  disposable: boolean
  /** True when this batch performs a genuine first verification / initial account creation transition. */
  bonusTransitionAllowed: boolean
  source: string
  extraWhereSql?: string
  extraWhereParams?: (string | number)[]
}

/**
 * Shared atomic builder used by Magic Link verify, Email Verification confirm, and Google OAuth:
 * returns alias upsert + 4 bonus statements to append inside the caller's verification db.batch().
 */
export async function buildVerificationRewardStatements(
  db: Database,
  input: VerificationRewardInput,
): Promise<{ statements: Statement[]; attemptedBonus: boolean }> {
  const statements: Statement[] = []
  const canonHash = typeof input.canonHash === 'string' && /^[a-f0-9]{64}$/.test(input.canonHash)
    ? input.canonHash
    : null
  const extraWhere = input.extraWhereSql ? ` AND (${input.extraWhereSql})` : ''
  const extraParams = input.extraWhereParams ?? []

  if (canonHash && (await hasCommerceTable(db, 'starter_email_aliases'))) {
    if (input.userId) {
      statements.push(
        sql(
          db,
          `INSERT INTO starter_email_aliases(email_canon_hash, user_id, verified, source, created_at, last_used_at)
           SELECT ?, ?, 1, ?, unixepoch(), unixepoch()
            WHERE 1 = 1${extraWhere}
           ON CONFLICT(email_canon_hash) DO NOTHING`,
          canonHash,
          input.userId,
          input.source,
          ...extraParams,
        ),
      )
    } else if (input.sessionTokenHash) {
      statements.push(
        sql(
          db,
          `INSERT INTO starter_email_aliases(email_canon_hash, user_id, verified, source, created_at, last_used_at)
           SELECT ?, s.user_id, 1, ?, unixepoch(), unixepoch()
             FROM starter_sessions s
            WHERE s.token_hash = ?${extraWhere}
           ON CONFLICT(email_canon_hash) DO NOTHING`,
          canonHash,
          input.source,
          input.sessionTokenHash,
          ...extraParams,
        ),
      )
    }
  }

  const config = resolveSignupBonusConfig(input.env)
  const environment: 'test' | 'live' = input.env.COMMERCE_MODE === 'live' ? 'live' : 'test'
  const eligible = Boolean(canonHash) && config.enabled && !input.disposable && input.bonusTransitionAllowed
  const bonusInput: SignupBonusStatementInput | null = eligible && canonHash
    ? {
        userId: input.userId ?? null,
        sessionTokenHash: input.userId ? null : (input.sessionTokenHash ?? null),
        subjectHash: canonHash,
        units: config.units,
        expiryDays: config.expiryDays,
        dailyCap: config.dailyCap,
        environment,
        orderId: crypto.randomUUID(),
        chargeId: crypto.randomUUID(),
        extraWhereSql: input.extraWhereSql,
        extraWhereParams: input.extraWhereParams,
      }
    : null

  const bonusStatements = await signupBonusBatchStatements(db, bonusInput)
  statements.push(...bonusStatements)
  return { statements, attemptedBonus: bonusStatements.length === 4 }
}

export async function lookupUserCanonicalAliasHash(db: Database, userId: string): Promise<string | null> {
  try {
    if (!(await hasCommerceTable(db, 'starter_email_aliases'))) return null
    const row = await sql(
      db,
      'SELECT email_canon_hash FROM starter_email_aliases WHERE user_id = ? AND verified = 1 ORDER BY last_used_at DESC LIMIT 1',
      userId,
    ).first<{ email_canon_hash: string }>()
    return row?.email_canon_hash ?? null
  } catch {
    return null
  }
}

/** Inserts/updates a verified alias inside the batch for the user of a just-created session (first-claim-wins). */
export function emailAliasUpsertBySessionStatement(
  db: Database,
  emailCanonHash: string,
  sessionTokenHash: string,
  source: string,
): Statement {
  return sql(
    db,
    `INSERT INTO starter_email_aliases(email_canon_hash, user_id, verified, source, created_at, last_used_at)
     SELECT ?, s.user_id, 1, ?, unixepoch(), unixepoch()
       FROM starter_sessions s
      WHERE s.token_hash = ?
     ON CONFLICT(email_canon_hash) DO NOTHING`,
    emailCanonHash,
    source,
    sessionTokenHash,
  )
}

/** Builds an idempotent alias verification upsert statement (first-claim-wins; never reassigns ownership). */
export function emailAliasUpsertStatement(
  db: Database,
  emailCanonHash: string,
  userId: string | null,
  source: string,
): Statement {
  return sql(
    db,
    `INSERT INTO starter_email_aliases(email_canon_hash, user_id, verified, source, created_at, last_used_at)
     SELECT ?, ?, 1, ?, unixepoch(), unixepoch()
      WHERE ? IS NOT NULL
     ON CONFLICT(email_canon_hash) DO NOTHING`,
    emailCanonHash,
    userId,
    source,
    userId,
  )
}

export async function recordBonusSkipDiagnostic(
  db: Database,
  userId: string,
  reason: string,
  subjectHash?: string | null,
): Promise<void> {
  try {
    if (!(await hasCommerceTable(db, 'starter_user_events'))) return
    const detail: Record<string, unknown> = { reason }
    if (subjectHash) detail.subjectPrefix = subjectHash.slice(0, 12)
    await sql(
      db,
      `INSERT OR IGNORE INTO starter_user_events(id, user_id, account_id, event_name, source, detail_json, created_at)
       VALUES (?, ?, NULL, 'signup_bonus_not_granted', 'server', ?, unixepoch())`,
      `sb-skip:${reason}:${userId}`,
      userId,
      JSON.stringify(detail),
    ).run()
  } catch {
    // Diagnostics must never affect verification success.
  }
}

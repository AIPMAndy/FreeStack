import { AdminOperationError, type AdminDatabase, type AdminPrincipal } from '../admin/control-plane/contracts.ts'
import type { AdminTimelineProvider, TimelineEvent, TimelineQuery } from '../kernel/contracts.ts'
import { likeSearchPattern } from '../lib/sql-like.ts'
import { owner, scopeGuard, type AccountContext } from './accounts.ts'
import { catalog, mode, type BillingEnv, type Mode, type Product } from './billing.ts'
import { chunkByD1Params } from './d1-chunk.ts'
import { DEFAULT_SUBSCRIPTION_GROUP, findSubscriptionConflict, listAccountSubscriptionStates, resolveSubscriptionGroup } from './billing/subscription-guard.ts'
import { CommerceError, now, sql, type Database, type Statement } from './db.ts'

export interface RedeemEnv extends BillingEnv {
  COMMERCE_REDEEM_ENABLED?: string
}

export function redeemEnabled(env: RedeemEnv): boolean {
  return env.COMMERCE_REDEEM_ENABLED === 'true'
}

// Unambiguous Crockford-like alphabet excluding 0, O, 1, I to avoid human transcription errors.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function randomSegment(length: number): string {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
  }
  return out
}

export function generateRedeemCode(prefix = ''): string {
  const cleanPrefix = prefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
  const core = `${randomSegment(4)}-${randomSegment(4)}-${randomSegment(4)}`
  return cleanPrefix ? `${cleanPrefix}-${core}` : core
}

export function normalizeRedeemCode(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const upper = raw.trim().toUpperCase()
  const compact = upper.replace(/[\s-]+/g, '')
  if (!/^[A-Z0-9]{6,64}$/.test(compact)) return upper.replace(/\s+/g, '')
  if (compact.length === 12) {
    return `${compact.slice(0, 4)}-${compact.slice(4, 8)}-${compact.slice(8, 12)}`
  }
  if (compact.length >= 14 && compact.length <= 28) {
    const prefix = compact.slice(0, compact.length - 12)
    const core = compact.slice(compact.length - 12)
    return `${prefix}-${core.slice(0, 4)}-${core.slice(4, 8)}-${core.slice(8, 12)}`
  }
  return compact
}

export function buildRedeemSubscriptionRef(accountId: string, sku: string): string {
  return `redeem:${accountId}:${sku}`
}

function defaultDurationDays(interval: Product['interval']): number {
  switch (interval) {
    case 'weekly':
      return 7
    case 'quarterly':
      return 90
    case 'yearly':
      return 365
    default:
      return 30
  }
}

function csvSafeCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value)
  const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str
  if (/[",\r\n]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`
  }
  return formulaSafe
}

function isMissingRedeemTable(error: unknown): boolean {
  return error instanceof Error && /no such table: (main\.)?starter_redeem_(batches|codes|records)\b/.test(error.message)
}

export interface CreateRedeemBatchInput {
  readonly name: string
  readonly description?: string
  readonly kind: 'credits' | 'subscription'
  readonly credits?: number
  readonly creditExpireDays?: number | null
  readonly planSku?: string | null
  readonly durationDays?: number | null
  readonly totalCodes: number
  readonly prefix?: string
  readonly codeExpiresAt?: number | null
}

export interface RedeemBatchSummary {
  readonly batchNo: string
  readonly name: string
  readonly description: string
  readonly kind: 'credits' | 'subscription'
  readonly credits: number
  readonly creditExpireDays: number | null
  readonly planSku: string | null
  readonly planFeature: string | null
  readonly durationDays: number | null
  readonly totalCodes: number
  readonly availableCodes: number
  readonly redeemedCodes: number
  readonly disabledCodes: number
  readonly revokedCodes: number
  readonly prefix: string
  readonly codeExpiresAt: number | null
  readonly status: 'active' | 'disabled'
  readonly environment: Mode
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

export async function createRedeemBatch(
  db: AdminDatabase,
  env: RedeemEnv,
  environment: Mode,
  principal: AdminPrincipal,
  input: CreateRedeemBatchInput,
  nowEpoch = now(),
): Promise<{ batch: RedeemBatchSummary; codes: string[] }> {
  const name = input.name.trim()
  if (name.length < 1 || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) {
    throw new AdminOperationError('invalid_name', 'Batch name must be 1..120 printable characters', 400)
  }
  const description = (input.description ?? '').trim()
  if (description.length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(description)) {
    throw new AdminOperationError('invalid_description', 'Description must be at most 500 characters', 400)
  }
  if (!Number.isSafeInteger(input.totalCodes) || input.totalCodes < 1 || input.totalCodes > 1000) {
    throw new AdminOperationError('invalid_quantity', 'totalCodes must be an integer between 1 and 1000', 400)
  }
  const prefix = (input.prefix ?? '').trim().toUpperCase()
  if (prefix && !/^[A-Z0-9]{2,8}$/.test(prefix)) {
    throw new AdminOperationError('invalid_prefix', 'prefix must be 2..8 uppercase letters or digits', 400)
  }
  const codeExpiresAt = input.codeExpiresAt ?? null
  if (codeExpiresAt !== null && (!Number.isSafeInteger(codeExpiresAt) || codeExpiresAt <= nowEpoch)) {
    throw new AdminOperationError('invalid_code_expiry', 'codeExpiresAt must be a future unix timestamp', 400)
  }

  let credits = 0
  let creditExpireDays: number | null = null
  let planSku: string | null = null
  let planFeature: string | null = null
  let durationDays: number | null = null

  if (input.kind === 'credits') {
    if (!Number.isSafeInteger(input.credits) || (input.credits ?? 0) < 1 || (input.credits ?? 0) > 10_000_000) {
      throw new AdminOperationError('invalid_credits', 'credits must be an integer between 1 and 10000000', 400)
    }
    credits = input.credits!
    if (input.creditExpireDays !== undefined && input.creditExpireDays !== null) {
      if (!Number.isSafeInteger(input.creditExpireDays) || input.creditExpireDays < 1 || input.creditExpireDays > 3650) {
        throw new AdminOperationError('invalid_credit_expire_days', 'creditExpireDays must be 1..3650', 400)
      }
      creditExpireDays = input.creditExpireDays
    }
  } else {
    const sku = (input.planSku ?? '').trim()
    const product = catalog(env).products.find(item => item.sku === sku && item.kind === 'subscription')
    if (!product) {
      throw new AdminOperationError('sku_not_found', `Subscription SKU '${sku}' is not in COMMERCE_CATALOG`, 404)
    }
    planSku = product.sku
    planFeature = product.feature ?? null
    credits = product.units
    const days = input.durationDays ?? defaultDurationDays(product.interval)
    if (!Number.isSafeInteger(days) || days < 1 || days > 1825) {
      throw new AdminOperationError('invalid_duration_days', 'durationDays must be 1..1825', 400)
    }
    durationDays = days
  }

  const batchNo = `RB-${new Date(nowEpoch * 1000).toISOString().slice(0, 10).replace(/-/g, '')}-${randomSegment(6)}`
  const generated = new Set<string>()
  while (generated.size < input.totalCodes) {
    generated.add(generateRedeemCode(prefix))
  }
  const codes = [...generated]

  const insertBatchStatement = db
    .prepare(
      `INSERT INTO starter_redeem_batches(
         batch_no, name, description, kind, credits, credit_expire_days,
         plan_sku, plan_feature, duration_days, total_codes, prefix,
         code_expires_at, status, environment, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    )
    .bind(
      batchNo,
      name,
      description,
      input.kind,
      credits,
      creditExpireDays,
      planSku,
      planFeature,
      durationDays,
      codes.length,
      prefix,
      codeExpiresAt,
      environment,
      principal.actorId,
      nowEpoch,
      nowEpoch,
    )

  // Strictly obey Cloudflare D1 100-parameter limit using safe 80-param chunking (3 bound params per code row)
  // and commit batch header, codes, and audit entry inside one atomic D1 batch.
  const chunks = chunkByD1Params(codes, 3)
  const insertStatements = [
    insertBatchStatement,
    ...chunks.map(chunk => {
      const placeholders = chunk.map(() => `(?, ?, 'available', ?)`).join(', ')
      const params: unknown[] = []
      for (const code of chunk) {
        params.push(code, batchNo, nowEpoch)
      }
      return db
        .prepare(`INSERT INTO starter_redeem_codes(code, batch_no, status, created_at) VALUES ${placeholders}`)
        .bind(...params)
    }),
  ]

  insertStatements.push(
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'redeem_batch_create', 'redeem_batch', ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        principal.actorId,
        batchNo,
        JSON.stringify({
          name,
          kind: input.kind,
          credits,
          creditExpireDays,
          planSku,
          durationDays,
          totalCodes: codes.length,
          prefix,
          codeExpiresAt,
        }),
        nowEpoch,
      ),
  )

  await db.batch(insertStatements)

  return {
    batch: {
      batchNo,
      name,
      description,
      kind: input.kind,
      credits,
      creditExpireDays,
      planSku,
      planFeature,
      durationDays,
      totalCodes: codes.length,
      availableCodes: codes.length,
      redeemedCodes: 0,
      disabledCodes: 0,
      revokedCodes: 0,
      prefix,
      codeExpiresAt,
      status: 'active',
      environment,
      createdBy: principal.actorId,
      createdAt: nowEpoch,
      updatedAt: nowEpoch,
    },
    codes,
  }
}

export async function listRedeemBatches(
  db: AdminDatabase,
  environment: Mode,
  query: { search?: string; kind?: 'credits' | 'subscription'; status?: 'active' | 'disabled'; page?: number; pageSize?: number },
): Promise<{ items: RedeemBatchSummary[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, query.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25))
  const offset = (page - 1) * pageSize
  const where: string[] = ['b.environment = ?']
  const params: unknown[] = [environment]
  if (query.kind) {
    where.push('b.kind = ?')
    params.push(query.kind)
  }
  if (query.status) {
    where.push('b.status = ?')
    params.push(query.status)
  }
  if (query.search?.trim()) {
    const pattern = likeSearchPattern(query.search)
    where.push("(b.batch_no LIKE ? ESCAPE '\\' OR b.name LIKE ? ESCAPE '\\' OR COALESCE(b.plan_sku, '') LIKE ? ESCAPE '\\')")
    params.push(pattern, pattern, pattern)
  }
  const whereSql = where.join(' AND ')

  const [countRow, rows] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS total FROM starter_redeem_batches b WHERE ${whereSql}`).bind(...params).first<{ total: number }>(),
    db
      .prepare(
        `SELECT
            b.batch_no AS batchNo,
            b.name,
            b.description,
            b.kind,
            b.credits,
            b.credit_expire_days AS creditExpireDays,
            b.plan_sku AS planSku,
            b.plan_feature AS planFeature,
            b.duration_days AS durationDays,
            b.total_codes AS totalCodes,
            b.prefix,
            b.code_expires_at AS codeExpiresAt,
            b.status,
            b.environment,
            b.created_by AS createdBy,
            b.created_at AS createdAt,
            b.updated_at AS updatedAt,
            COALESCE(SUM(CASE WHEN c.status = 'available' THEN 1 ELSE 0 END), 0) AS availableCodes,
            COALESCE(SUM(CASE WHEN c.status = 'redeemed' THEN 1 ELSE 0 END), 0) AS redeemedCodes,
            COALESCE(SUM(CASE WHEN c.status = 'disabled' THEN 1 ELSE 0 END), 0) AS disabledCodes,
            COALESCE(SUM(CASE WHEN c.status = 'revoked' THEN 1 ELSE 0 END), 0) AS revokedCodes
          FROM starter_redeem_batches b
          LEFT JOIN starter_redeem_codes c ON c.batch_no = b.batch_no
         WHERE ${whereSql}
         GROUP BY b.batch_no
         ORDER BY b.created_at DESC, b.batch_no DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all<RedeemBatchSummary>(),
  ])

  return {
    items: rows.results.map(item => ({
      ...item,
      credits: Number(item.credits),
      totalCodes: Number(item.totalCodes),
      availableCodes: Number(item.availableCodes),
      redeemedCodes: Number(item.redeemedCodes),
      disabledCodes: Number(item.disabledCodes),
      revokedCodes: Number(item.revokedCodes),
    })),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

export interface RedeemCodeAdminRow {
  readonly code: string
  readonly batchNo: string
  readonly batchName: string
  readonly kind: 'credits' | 'subscription'
  readonly credits: number
  readonly planSku: string | null
  readonly durationDays: number | null
  readonly status: 'available' | 'redeemed' | 'disabled' | 'revoked'
  readonly redeemedByUserId: string | null
  readonly redeemedAccountId: string | null
  readonly redeemedAt: number | null
  readonly revokedAt: number | null
  readonly revokeReason: string | null
  readonly createdAt: number
}

export async function listRedeemCodes(
  db: AdminDatabase,
  environment: Mode,
  query: { batchNo?: string; status?: 'available' | 'redeemed' | 'disabled' | 'revoked'; search?: string; page?: number; pageSize?: number },
): Promise<{ items: RedeemCodeAdminRow[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, query.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 50))
  const offset = (page - 1) * pageSize
  const where: string[] = ['b.environment = ?']
  const params: unknown[] = [environment]
  if (query.batchNo?.trim()) {
    where.push('c.batch_no = ?')
    params.push(query.batchNo.trim())
  }
  if (query.status) {
    where.push('c.status = ?')
    params.push(query.status)
  }
  if (query.search?.trim()) {
    const pattern = likeSearchPattern(query.search.toUpperCase())
    where.push("(c.code LIKE ? ESCAPE '\\' OR c.batch_no LIKE ? ESCAPE '\\')")
    params.push(pattern, pattern)
  }
  const whereSql = where.join(' AND ')

  const [countRow, rows] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total
           FROM starter_redeem_codes c
           JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
          WHERE ${whereSql}`,
      )
      .bind(...params)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT
            c.code,
            c.batch_no AS batchNo,
            b.name AS batchName,
            b.kind,
            b.credits,
            b.plan_sku AS planSku,
            b.duration_days AS durationDays,
            c.status,
            c.redeemed_by_user_id AS redeemedByUserId,
            c.redeemed_account_id AS redeemedAccountId,
            c.redeemed_at AS redeemedAt,
            c.revoked_at AS revokedAt,
            c.revoke_reason AS revokeReason,
            c.created_at AS createdAt
          FROM starter_redeem_codes c
          JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
         WHERE ${whereSql}
         ORDER BY c.created_at DESC, c.code ASC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all<RedeemCodeAdminRow>(),
  ])

  return {
    items: rows.results.map(item => ({
      ...item,
      credits: Number(item.credits),
    })),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

export async function toggleRedeemCodeStatus(
  db: AdminDatabase,
  environment: Mode,
  principal: AdminPrincipal,
  input: { code: string; enabled: boolean; reason?: string },
  nowEpoch = now(),
): Promise<{ ok: true; code: string; status: 'available' | 'disabled' }> {
  const code = normalizeRedeemCode(input.code)
  if (!code) throw new AdminOperationError('invalid_code', 'Redeem code is required', 400)
  let existing = await db
    .prepare(
      `SELECT c.code, c.status, c.batch_no AS batchNo
         FROM starter_redeem_codes c
         JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
        WHERE c.code = ? AND b.environment = ?`,
    )
    .bind(code, environment)
    .first<{ code: string; status: string; batchNo: string }>()
  if (!existing) {
    const compact = code.replace(/[\s-]+/g, '')
    if (compact && compact !== code) {
      existing = await db
        .prepare(
          `SELECT c.code, c.status, c.batch_no AS batchNo
             FROM starter_redeem_codes c
             JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
            WHERE UPPER(REPLACE(c.code, '-', '')) = ? AND b.environment = ?`,
        )
        .bind(compact, environment)
        .first<{ code: string; status: string; batchNo: string }>()
    }
  }
  if (!existing) throw new AdminOperationError('code_not_found', 'Redeem code not found', 404)
  if (existing.status === 'redeemed' || existing.status === 'revoked') {
    throw new AdminOperationError('code_immutable', `Cannot toggle a ${existing.status} redeem code`, 409)
  }
  const nextStatus: 'available' | 'disabled' = input.enabled ? 'available' : 'disabled'
  await db.batch([
    db
      .prepare('UPDATE starter_redeem_codes SET status = ? WHERE code = ? AND status IN (\'available\', \'disabled\')')
      .bind(nextStatus, existing.code),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'redeem_code_toggle', 'redeem_code', ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        principal.actorId,
        existing.code,
        JSON.stringify({ batchNo: existing.batchNo, from: existing.status, to: nextStatus, reason: input.reason ?? '' }),
        nowEpoch,
      ),
  ])
  return { ok: true, code: existing.code, status: nextStatus }
}

export async function exportRedeemCodesCsv(
  db: AdminDatabase,
  env: RedeemEnv,
  environment: Mode,
  query: { batchNo?: string; status?: 'available' | 'redeemed' | 'disabled' | 'revoked' },
  principal?: AdminPrincipal,
): Promise<{ filename: string; csv: string; count: number }> {
  const where: string[] = ['b.environment = ?']
  const params: unknown[] = [environment]
  if (query.batchNo?.trim()) {
    where.push('c.batch_no = ?')
    params.push(query.batchNo.trim())
  }
  if (query.status) {
    where.push('c.status = ?')
    params.push(query.status)
  }
  const rows = await db
    .prepare(
      `SELECT
          c.code,
          c.batch_no AS batchNo,
          b.name AS batchName,
          b.kind,
          b.credits,
          b.plan_sku AS planSku,
          b.duration_days AS durationDays,
          b.code_expires_at AS codeExpiresAt,
          c.status,
          c.redeemed_account_id AS redeemedAccountId,
          c.redeemed_at AS redeemedAt
        FROM starter_redeem_codes c
        JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
       WHERE ${where.join(' AND ')}
       ORDER BY c.batch_no DESC, c.code ASC
       LIMIT 10000`,
    )
    .bind(...params)
    .all<{
      code: string
      batchNo: string
      batchName: string
      kind: string
      credits: number
      planSku: string | null
      durationDays: number | null
      codeExpiresAt: number | null
      status: string
      redeemedAccountId: string | null
      redeemedAt: number | null
    }>()

  const origin = (env.COMMERCE_ORIGIN ?? '').replace(/\/+$/, '')
  const header = [
    'code',
    'redeem_url',
    'batch_no',
    'batch_name',
    'kind',
    'credits',
    'plan_sku',
    'duration_days',
    'status',
    'code_expires_at',
    'redeemed_account_id',
    'redeemed_at',
  ]
  const lines = [header.join(',')]
  for (const row of rows.results) {
    const directUrl = origin ? `${origin}/account/redeem?code=${encodeURIComponent(row.code)}` : `/account/redeem?code=${encodeURIComponent(row.code)}`
    lines.push(
      [
        row.code,
        directUrl,
        row.batchNo,
        row.batchName,
        row.kind,
        row.credits,
        row.planSku ?? '',
        row.durationDays ?? '',
        row.status,
        row.codeExpiresAt ? new Date(row.codeExpiresAt * 1000).toISOString() : '',
        row.redeemedAccountId ?? '',
        row.redeemedAt ? new Date(row.redeemedAt * 1000).toISOString() : '',
      ]
        .map(csvSafeCell)
        .join(','),
    )
  }

  const suffix = query.batchNo?.trim() ? query.batchNo.trim().replace(/[^A-Za-z0-9_-]/g, '') : 'all'
  if (principal) {
    await db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'redeem_codes_export', 'redeem_batch', ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        principal.actorId,
        query.batchNo?.trim() || 'all',
        JSON.stringify({
          batchNo: query.batchNo?.trim() ?? null,
          status: query.status ?? null,
          count: rows.results.length,
          environment,
        }),
        now(),
      )
      .run()
  }
  return {
    filename: `redeem-codes-${suffix}.csv`,
    csv: lines.join('\n') + '\n',
    count: rows.results.length,
  }
}

export interface RedeemRecordAdminRow {
  readonly id: string
  readonly batchNo: string
  readonly batchName: string
  readonly code: string
  readonly userId: string
  readonly accountId: string
  readonly accountKind: 'personal' | 'team'
  readonly kind: 'credits' | 'subscription'
  readonly orderId: string
  readonly chargeId: string
  readonly creditsGranted: number
  readonly planSku: string | null
  readonly periodStarts: number | null
  readonly periodExpires: number | null
  readonly status: 'applied' | 'revoked'
  readonly createdAt: number
  readonly revokedAt: number | null
  readonly revokedBy: string | null
  readonly revokeReason: string | null
  readonly reclaimedCredits: number
}

export async function listAdminRedeemRecords(
  db: AdminDatabase,
  environment: Mode,
  query: { batchNo?: string; accountId?: string; status?: 'applied' | 'revoked'; search?: string; page?: number; pageSize?: number },
): Promise<{ items: RedeemRecordAdminRow[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, query.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 50))
  const offset = (page - 1) * pageSize
  const where: string[] = ['b.environment = ?']
  const params: unknown[] = [environment]
  if (query.batchNo?.trim()) {
    where.push('r.batch_no = ?')
    params.push(query.batchNo.trim())
  }
  if (query.accountId?.trim()) {
    where.push('r.account_id = ?')
    params.push(query.accountId.trim())
  }
  if (query.status) {
    where.push('r.status = ?')
    params.push(query.status)
  }
  if (query.search?.trim()) {
    const pattern = likeSearchPattern(query.search)
    where.push("(r.code LIKE ? ESCAPE '\\' OR r.batch_no LIKE ? ESCAPE '\\' OR r.account_id LIKE ? ESCAPE '\\' OR r.user_id LIKE ? ESCAPE '\\')")
    params.push(pattern, pattern, pattern, pattern)
  }
  const whereSql = where.join(' AND ')

  const [countRow, rows] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total
           FROM starter_redeem_records r
           JOIN starter_redeem_batches b ON b.batch_no = r.batch_no
          WHERE ${whereSql}`,
      )
      .bind(...params)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT
            r.id,
            r.batch_no AS batchNo,
            b.name AS batchName,
            r.code,
            r.user_id AS userId,
            r.account_id AS accountId,
            r.account_kind AS accountKind,
            r.kind,
            r.order_id AS orderId,
            r.charge_id AS chargeId,
            r.credits_granted AS creditsGranted,
            r.plan_sku AS planSku,
            r.period_starts AS periodStarts,
            r.period_expires AS periodExpires,
            r.status,
            r.created_at AS createdAt,
            r.revoked_at AS revokedAt,
            r.revoked_by AS revokedBy,
            r.revoke_reason AS revokeReason,
            r.reclaimed_credits AS reclaimedCredits
          FROM starter_redeem_records r
          JOIN starter_redeem_batches b ON b.batch_no = r.batch_no
         WHERE ${whereSql}
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all<RedeemRecordAdminRow>(),
  ])

  return {
    items: rows.results.map(item => ({
      ...item,
      creditsGranted: Number(item.creditsGranted),
      reclaimedCredits: Number(item.reclaimedCredits),
    })),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

export interface RedeemResult {
  readonly recordId: string
  readonly code: string
  readonly batchNo: string
  readonly batchName: string
  readonly kind: 'credits' | 'subscription'
  readonly creditsGranted: number
  readonly planSku: string | null
  readonly periodStarts: number | null
  readonly periodExpires: number | null
  readonly extended: boolean
}

/**
 * Redeems a promotional/gift code for the current personal or team account.
 * Protected by:
 * 1) Feature toggle `COMMERCE_REDEEM_ENABLED=true`.
 * 2) Per-account owner & scope guard (supports both personal & team accounts).
 * 3) DB-level `UNIQUE (batch_no, account_id)` + `starter_guard_redeem_record_insert` BEFORE INSERT trigger
 *    inside a single atomic D1 `db.batch()`, preventing concurrent double-redeem races.
 */
export async function redeemCodeForAccount(
  db: Database,
  env: RedeemEnv,
  context: AccountContext,
  rawCode: unknown,
  nowEpoch = now(),
): Promise<RedeemResult> {
  if (!redeemEnabled(env)) throw new CommerceError('not_found', 404)
  owner(context)
  const environment = mode(env)
  if (!environment) throw new CommerceError('commerce_unavailable', 503)

  const code = normalizeRedeemCode(rawCode)
  const compactInput = typeof rawCode === 'string' ? rawCode.toUpperCase().replace(/[\s-]+/g, '') : ''
  if (!code || compactInput.length < 6 || compactInput.length > 64 || !/^[A-Z0-9]+$/.test(compactInput)) {
    throw new CommerceError('redeem_code_invalid', 400)
  }

  const guard = scopeGuard(context)
  const userState = await sql(
    db,
    `SELECT email_verified FROM starter_users WHERE id = ? AND ${guard.condition}`,
    context.userId,
    ...guard.values,
  ).first<{ email_verified: number }>()
  if (!userState) throw new CommerceError('scope_changed', 409)
  if (userState.email_verified !== 1) throw new CommerceError('email_unverified', 403)

  let codeRow = await sql(
    db,
    `SELECT
        c.code,
        c.batch_no AS batchNo,
        c.status AS codeStatus,
        b.name AS batchName,
        b.kind,
        b.credits,
        b.credit_expire_days AS creditExpireDays,
        b.plan_sku AS planSku,
        b.plan_feature AS planFeature,
        b.duration_days AS durationDays,
        b.code_expires_at AS codeExpiresAt,
        b.status AS batchStatus,
        b.environment
      FROM starter_redeem_codes c
      JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
     WHERE c.code = ? AND b.environment = ?`,
    code,
    environment,
  ).first<{
    code: string
    batchNo: string
    codeStatus: string
    batchName: string
    kind: 'credits' | 'subscription'
    credits: number
    creditExpireDays: number | null
    planSku: string | null
    planFeature: string | null
    durationDays: number | null
    codeExpiresAt: number | null
    batchStatus: string
    environment: Mode
  }>()


  if (!codeRow) {
    codeRow = await sql(
      db,
      `SELECT c.code, c.batch_no AS batchNo, c.status AS codeStatus, b.name AS batchName, b.kind, b.credits,
              b.credit_expire_days AS creditExpireDays, b.plan_sku AS planSku, b.plan_feature AS planFeature,
              b.duration_days AS durationDays, b.code_expires_at AS codeExpiresAt, b.status AS batchStatus, b.environment
         FROM starter_redeem_codes c
         JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
        WHERE UPPER(REPLACE(c.code, '-', '')) = ? AND b.environment = ?`,
      compactInput,
      environment,
    ).first<{
      code: string
      batchNo: string
      codeStatus: string
      batchName: string
      kind: 'credits' | 'subscription'
      credits: number
      creditExpireDays: number | null
      planSku: string | null
      planFeature: string | null
      durationDays: number | null
      codeExpiresAt: number | null
      batchStatus: string
      environment: Mode
    }>()
  }

  if (!codeRow) throw new CommerceError('redeem_code_not_found', 404)
  if (codeRow.batchStatus !== 'active' || codeRow.codeStatus === 'disabled' || codeRow.codeStatus === 'revoked') {
    throw new CommerceError('redeem_code_disabled', 409)
  }
  if (codeRow.codeStatus === 'redeemed') {
    throw new CommerceError('redeem_code_used', 409)
  }
  if (codeRow.codeExpiresAt !== null && codeRow.codeExpiresAt <= nowEpoch) {
    throw new CommerceError('redeem_code_expired', 409)
  }

  const alreadyClaimed = await sql(
    db,
    'SELECT 1 FROM starter_redeem_records WHERE batch_no = ? AND account_id = ?',
    codeRow.batchNo,
    context.accountId,
  ).first()
  if (alreadyClaimed) {
    throw new CommerceError('redeem_batch_already_claimed', 409)
  }

  const recordId = crypto.randomUUID()
  const chargeId = `redeem-chg-${recordId}`

  if (codeRow.kind === 'credits') {
    const orderId = `redeem-ord-${recordId}`
    const expiresAt = codeRow.creditExpireDays ? nowEpoch + codeRow.creditExpireDays * 86400 : null
    const stmts: Statement[] = [
      sql(
        db,
        `UPDATE starter_redeem_codes
            SET status = 'redeemed',
                redeemed_by_user_id = ?,
                redeemed_account_id = ?,
                redeemed_at = ?
          WHERE code = ?
            AND status = 'available'
            AND EXISTS (
              SELECT 1 FROM starter_redeem_batches b
               WHERE b.batch_no = starter_redeem_codes.batch_no
                 AND b.status = 'active'
                 AND b.environment = ?
                 AND (b.code_expires_at IS NULL OR b.code_expires_at > ?)
            )`,
        context.userId,
        context.accountId,
        nowEpoch,
        codeRow.code,
        environment,
        nowEpoch,
      ),
      sql(
        db,
        `INSERT INTO starter_orders(
           id, account_id, buyer_id, request_key, provider, environment, sku,
           product_ref, kind, units, feature, minor_amount, currency, status, created
         ) VALUES (?, ?, ?, ?, 'redeem', ?, ?, ?, 'pack', ?, NULL, 0, 'USD', 'paid', ?)`,
        orderId,
        context.accountId,
        context.userId,
        `redeem-${recordId}`,
        environment,
        `redeem:${codeRow.batchNo}`,
        `redeem:${codeRow.batchNo}`,
        codeRow.credits,
        nowEpoch,
      ),
      sql(
        db,
        `INSERT INTO starter_charges(
           id, order_id, provider, environment, payment_ref, cycle_ref,
           minor_amount, currency, units, feature, period_start, period_end
         ) VALUES (?, ?, 'redeem', ?, ?, 'one', 0, 'USD', ?, NULL, ?, ?)`,
        chargeId,
        orderId,
        environment,
        `redeem-pay-${recordId}`,
        codeRow.credits,
        nowEpoch,
        expiresAt,
      ),
      sql(
        db,
        `INSERT INTO starter_credit_batches(id, account_id, units, starts, expires)
         VALUES (?, ?, ?, ?, ?)`,
        chargeId,
        context.accountId,
        codeRow.credits,
        nowEpoch,
        expiresAt,
      ),
      sql(
        db,
        `INSERT INTO starter_redeem_records(
           id, batch_no, code, user_id, account_id, account_kind, kind,
           order_id, charge_id, credits_granted, plan_sku, period_starts, period_expires,
           status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'credits', ?, ?, ?, NULL, ?, ?, 'applied', ?)`,
        recordId,
        codeRow.batchNo,
        codeRow.code,
        context.userId,
        context.accountId,
        context.kind,
        orderId,
        chargeId,
        codeRow.credits,
        nowEpoch,
        expiresAt,
        nowEpoch,
      ),
    ]

    try {
      await db.batch(stmts)
    } catch (error) {
      throw await resolveRedeemBatchError(db, error, codeRow.code, environment, nowEpoch)
    }

    return {
      recordId,
      code: codeRow.code,
      batchNo: codeRow.batchNo,
      batchName: codeRow.batchName,
      kind: 'credits',
      creditsGranted: codeRow.credits,
      planSku: null,
      periodStarts: nowEpoch,
      periodExpires: expiresAt,
      extended: false,
    }
  }

  // Subscription plan redeem code:
  // - Block if account has an active/non-ended external paid subscription or a conflicting SKU.
  // - Seamlessly extend same-SKU active internal subscription with CAS retry on concurrent extension.
  const planSku = codeRow.planSku!
  const durationDays = codeRow.durationDays!
  const catalogProducts = catalog(env).products
  const product = catalogProducts.find(item => item.sku === planSku && item.kind === 'subscription')
  const currency = product?.currency ?? 'USD'
  const feature = codeRow.planFeature ?? product?.feature ?? null
  const grantedUnits = codeRow.credits > 0 ? codeRow.credits : (product?.units ?? 0)
  const subscriptionRef = buildRedeemSubscriptionRef(context.accountId, planSku)
  const planGroup = product?.subscriptionGroup?.trim() || DEFAULT_SUBSCRIPTION_GROUP

  const maxAttempts = 3
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const allStates = await listAccountSubscriptionStates(db, context.accountId, environment, nowEpoch)
    const conflict = findSubscriptionConflict(
      allStates,
      { sku: planSku, subscriptionGroup: planGroup, catalogProducts, mode: 'redeem', nowSec: nowEpoch },
      catalogProducts,
    )
    if (conflict) throw new CommerceError(conflict.code, 409)

    const activeSubsList = allStates.filter(
      sub => !sub.isOpenCheckout && resolveSubscriptionGroup(catalogProducts, sub.sku) === planGroup,
    )
    const sameSkuSubs = activeSubsList.filter(sub => sub.sku === planSku)
    const maxActiveExpires = sameSkuSubs.reduce((max, item) => Math.max(max, Number(item.maxExpires ?? 0)), 0)
    const extended = maxActiveExpires > nowEpoch
    const periodStarts = extended ? maxActiveExpires : nowEpoch
    const periodExpires = periodStarts + durationDays * 86400
    const observedAtMs = Date.now()

    const existingRedeemOrder = await sql(
      db,
      `SELECT id, revision
         FROM starter_orders
        WHERE account_id = ?
          AND environment = ?
          AND provider = 'redeem'
          AND subscription_ref = ?
        LIMIT 1`,
      context.accountId,
      environment,
      subscriptionRef,
    ).first<{ id: string; revision: number }>()

    const orderId = existingRedeemOrder?.id ?? `redeem-sub-${recordId}`
    const cycleRef = `redeem:${periodStarts}:${recordId.slice(0, 8)}`
    const stmts: Statement[] = [
      sql(
        db,
        `UPDATE starter_redeem_codes
            SET status = 'redeemed',
                redeemed_by_user_id = ?,
                redeemed_account_id = ?,
                redeemed_at = ?
          WHERE code = ?
            AND status = 'available'
            AND EXISTS (
              SELECT 1 FROM starter_redeem_batches b
               WHERE b.batch_no = starter_redeem_codes.batch_no
                 AND b.status = 'active'
                 AND b.environment = ?
                 AND (b.code_expires_at IS NULL OR b.code_expires_at > ?)
            )`,
        context.userId,
        context.accountId,
        nowEpoch,
        codeRow.code,
        environment,
        nowEpoch,
      ),
    ]

    if (existingRedeemOrder) {
      stmts.push(
        sql(
          db,
          `UPDATE starter_orders
              SET status = 'paid',
                  subscription_status = 'active',
                  subscription_checked = ?,
                  revision = ?
            WHERE id = ?`,
          observedAtMs,
          Number(existingRedeemOrder.revision ?? 0) + 1,
          orderId,
        ),
      )
    } else {
      stmts.push(
        sql(
          db,
          `INSERT INTO starter_orders(
             id, account_id, buyer_id, request_key, provider, environment, sku,
             product_ref, kind, units, feature, minor_amount, currency, status,
             created, subscription_ref, subscription_status, subscription_checked
           ) VALUES (?, ?, ?, ?, 'redeem', ?, ?, ?, 'subscription', ?, ?, 0, ?, 'paid', ?, ?, 'active', ?)`,
          orderId,
          context.accountId,
          context.userId,
          `redeem-${recordId}`,
          environment,
          planSku,
          `redeem:${planSku}`,
          grantedUnits,
          feature,
          currency,
          nowEpoch,
          subscriptionRef,
          observedAtMs,
        ),
      )
    }

    stmts.push(
      sql(
        db,
        `INSERT INTO starter_charges(
           id, order_id, provider, environment, payment_ref, cycle_ref,
           minor_amount, currency, period_start, period_end, feature, units, subscription_ref
         ) VALUES (?, ?, 'redeem', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        chargeId,
        orderId,
        environment,
        `redeem-pay-${recordId}`,
        cycleRef,
        currency,
        periodStarts,
        periodExpires,
        feature,
        grantedUnits,
        subscriptionRef,
      ),
      sql(
        db,
        `INSERT INTO starter_subscription_periods(
           order_id, subscription_ref, cycle_ref, starts, expires, observed_at, source_event_ref
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        orderId,
        subscriptionRef,
        cycleRef,
        periodStarts,
        periodExpires,
        observedAtMs,
        `redeem:${recordId}`,
      ),
      sql(
        db,
        `INSERT INTO starter_active_service_windows(
           id, order_id, charge_id, cycle_ref, starts_at, expires_at, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
        chargeId,
        orderId,
        chargeId,
        cycleRef,
        periodStarts,
        periodExpires,
        nowEpoch,
      ),
    )

    if (grantedUnits > 0) {
      // DB trigger starter_grant_batch automatically records the grant in starter_credit_ledger.
      stmts.push(
        sql(
          db,
          `INSERT INTO starter_credit_batches(id, account_id, units, starts, expires)
           VALUES (?, ?, ?, ?, ?)`,
          chargeId,
          context.accountId,
          grantedUnits,
          periodStarts,
          periodExpires,
        ),
      )
    }

    stmts.push(
      sql(
        db,
        `INSERT INTO starter_redeem_records(
           id, batch_no, code, user_id, account_id, account_kind, kind,
           order_id, charge_id, credits_granted, plan_sku, period_starts, period_expires,
           status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'subscription', ?, ?, ?, ?, ?, ?, 'applied', ?)`,
        recordId,
        codeRow.batchNo,
        codeRow.code,
        context.userId,
        context.accountId,
        context.kind,
        orderId,
        chargeId,
        grantedUnits,
        planSku,
        periodStarts,
        periodExpires,
        nowEpoch,
      ),
    )

    try {
      await db.batch(stmts)
      return {
        recordId,
        code: codeRow.code,
        batchNo: codeRow.batchNo,
        batchName: codeRow.batchName,
        kind: 'subscription',
        creditsGranted: grantedUnits,
        planSku,
        periodStarts,
        periodExpires,
        extended,
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : ''
      const retryable =
        msg.includes('order_revision_conflict') ||
        msg.includes('overlapping_service_period') ||
        msg.includes('overlapping_subscription_period') ||
        /UNIQUE constraint failed.*starter_orders\.subscription_ref/i.test(msg)
      if (attempt < maxAttempts - 1 && retryable) {
        continue
      }
      throw await resolveRedeemBatchError(db, error, codeRow.code, environment, nowEpoch)
    }
  }
  throw new CommerceError('commerce_retry', 503)
}

async function resolveRedeemBatchError(
  db: Database,
  error: unknown,
  code: string,
  environment: Mode,
  nowEpoch: number,
): Promise<CommerceError> {
  const message = error instanceof Error ? error.message : ''
  if (message.includes('redeem_code_unavailable')) {
    try {
      const state = await sql(
        db,
        `SELECT c.status AS codeStatus, b.status AS batchStatus, b.code_expires_at AS codeExpiresAt
           FROM starter_redeem_codes c
           JOIN starter_redeem_batches b ON b.batch_no = c.batch_no
          WHERE c.code = ? AND b.environment = ?`,
        code,
        environment,
      ).first<{ codeStatus: string; batchStatus: string; codeExpiresAt: number | null }>()
      if (state) {
        if (state.batchStatus !== 'active' || state.codeStatus === 'disabled' || state.codeStatus === 'revoked') {
          return new CommerceError('redeem_code_disabled', 409)
        }
        if (state.codeExpiresAt !== null && state.codeExpiresAt <= Math.max(nowEpoch, now())) {
          return new CommerceError('redeem_code_expired', 409)
        }
      }
    } catch {
      // Fall back to redeem_code_used if state lookup fails.
    }
    return new CommerceError('redeem_code_used', 409)
  }
  if (/UNIQUE constraint failed.*starter_redeem_records\.(batch_no|code)/i.test(message)) {
    return new CommerceError(message.includes('batch_no') ? 'redeem_batch_already_claimed' : 'redeem_code_used', 409)
  }
  if (message.includes('overlapping_service_period') || message.includes('overlapping_subscription_period')) {
    return new CommerceError('redeem_plan_conflict', 409)
  }
  return error instanceof CommerceError ? error : new CommerceError('commerce_retry', 503)
}

/**
 * Revokes an applied redemption record with exact accounting:
 * - Credits code: revokes unused credits only (`starter_credit_batches.revoked = 1`),
 *   records exact `reclaimed_credits` (never deducts negative balances from spent usage).
 * - Subscription code: traverses active windows for this order in `starts_at ASC` order and
 *   stops (`break`) at the first in-use window (`spent > 0 || held > 0`) so active consumed
 *   periods are never corrupted; revokes only unused windows and their unused credit batches.
 */
export async function revokeRedeemRecord(
  db: AdminDatabase,
  environment: Mode,
  principal: AdminPrincipal,
  input: { recordId: string; reason: string },
  nowEpoch = now(),
): Promise<{
  ok: true
  recordId: string
  reclaimedCredits: number
  revokedWindows: number
  stoppedOnInUseWindow: boolean
  auditId: string
}> {
  const reason = input.reason.trim()
  if (reason.length < 2 || reason.length > 200 || /[\x00-\x1f\x7f]/.test(reason)) {
    throw new AdminOperationError('invalid_reason', 'Revoke reason must be 2..200 printable characters', 400)
  }

  const record = await db
    .prepare(
      `SELECT
          r.id,
          r.batch_no AS batchNo,
          r.code,
          r.account_id AS accountId,
          r.kind,
          r.order_id AS orderId,
          r.charge_id AS chargeId,
          r.credits_granted AS creditsGranted,
          r.period_starts AS periodStarts,
          r.period_expires AS periodExpires,
          r.status
        FROM starter_redeem_records r
        JOIN starter_redeem_batches b ON b.batch_no = r.batch_no
       WHERE r.id = ? AND b.environment = ?`,
    )
    .bind(input.recordId, environment)
    .first<{
      id: string
      batchNo: string
      code: string
      accountId: string
      kind: 'credits' | 'subscription'
      orderId: string
      chargeId: string
      creditsGranted: number
      periodStarts: number | null
      periodExpires: number | null
      status: string
    }>()

  if (!record) throw new AdminOperationError('record_not_found', 'Redeem record not found', 404)
  if (record.status === 'revoked') {
    throw new AdminOperationError('already_revoked', 'Redeem record is already revoked', 409)
  }

  const auditId = crypto.randomUUID()
  const stmts = []
  let revokedWindows = 0
  let stoppedOnInUseWindow = false

  if (record.kind === 'credits') {
    // Gate every side-effect statement on status = 'applied' so concurrent double-revokes are strict no-ops.
    // Trigger starter_reclaim_batch atomically writes the exact (units - spent) reclaim row in starter_credit_ledger,
    // sets revoked = 1, and releases unsettled held tasks.
    stmts.push(
      db
        .prepare(
          `UPDATE starter_charges
              SET refunded = 1
            WHERE id = ? AND refunded = 0
              AND EXISTS (SELECT 1 FROM starter_redeem_records WHERE id = ? AND status = 'applied')`,
        )
        .bind(record.chargeId, record.id),
      db
        .prepare(
          `UPDATE starter_orders
              SET status = 'refunded'
            WHERE id = ? AND kind <> 'subscription'
              AND EXISTS (SELECT 1 FROM starter_redeem_records WHERE id = ? AND status = 'applied')`,
        )
        .bind(record.orderId, record.id),
    )
  } else {
    const windowsRes = await db
      .prepare(
        `SELECT
            w.order_id AS orderId,
            w.id AS windowId,
            w.charge_id AS chargeId,
            w.cycle_ref AS cycleRef,
            w.starts_at AS startsAt,
            w.expires_at AS expiresAt,
            COALESCE(b.units, 0) AS units,
            COALESCE(b.available, 0) AS available,
            COALESCE(b.spent, 0) AS spent,
            COALESCE(b.held, 0) AS held
          FROM starter_active_service_windows w
          JOIN starter_orders o ON o.id = w.order_id
          LEFT JOIN starter_batch_balance b ON b.id = w.charge_id
         WHERE w.status = 'active'
           AND o.account_id = ?
           AND o.environment = ?
           AND o.sku = (
             SELECT o2.sku FROM starter_orders o2 WHERE o2.id = ?
           )
         ORDER BY w.starts_at ASC, w.id ASC`,
      )
      .bind(record.accountId, environment, record.orderId)
      .all<{
        orderId: string
        windowId: string
        chargeId: string
        cycleRef: string
        startsAt: number
        expiresAt: number
        units: number
        available: number
        spent: number
        held: number
      }>()

    const appliedGuard = "EXISTS (SELECT 1 FROM starter_redeem_records WHERE id = ? AND status = 'applied')"
    const targetIdx = windowsRes.results.findIndex(w => w.chargeId === record.chargeId)
    const targetWin = targetIdx >= 0 ? windowsRes.results[targetIdx] : undefined

    if (targetWin) {
      const targetInUse = Number(targetWin.spent) > 0 || Number(targetWin.held) > 0
      revokedWindows += 1
      // Always converge charge + credit batch + service window through starter_reclaim_batch trigger
      // so no torn active features or manual reclaim ledger rows are left behind.
      stmts.push(
        db
          .prepare(`UPDATE starter_charges SET refunded = 1 WHERE id = ? AND refunded = 0 AND ${appliedGuard}`)
          .bind(targetWin.chargeId, record.id),
      )

      if (!targetInUse) {
        // Shift subsequent contiguous unused windows in the same chain left to close the revoked period.
        const shiftSec = Math.max(0, Number(targetWin.expiresAt) - Number(targetWin.startsAt))
        let expectedStart = Number(targetWin.expiresAt)
        if (shiftSec > 0) {
          for (let i = targetIdx + 1; i < windowsRes.results.length; i += 1) {
            const win = windowsRes.results[i]!
            if (Number(win.spent) > 0 || Number(win.held) > 0) {
              stoppedOnInUseWindow = true
              break
            }
            if (Number(win.startsAt) !== expectedStart) break
            stmts.push(
              db
                .prepare(`UPDATE starter_active_service_windows SET starts_at = starts_at - ?, expires_at = expires_at - ? WHERE id = ? AND status = 'active' AND ${appliedGuard}`)
                .bind(shiftSec, shiftSec, win.windowId, record.id),
              db
                .prepare(`UPDATE starter_credit_batches SET starts = starts - ?, expires = expires - ? WHERE id = ? AND starts IS NOT NULL AND ${appliedGuard}`)
                .bind(shiftSec, shiftSec, win.chargeId, record.id),
              db
                .prepare(`UPDATE starter_subscription_periods SET starts = starts - ?, expires = expires - ? WHERE order_id = ? AND cycle_ref = ? AND ${appliedGuard}`)
                .bind(shiftSec, shiftSec, win.orderId, win.cycleRef, record.id),
            )
            expectedStart = Number(win.expiresAt)
          }
        }
      } else {
        // Do not shift subsequent windows when the revoked period was already partially consumed.
        stoppedOnInUseWindow = true
      }
    }

    stmts.push(
      db
        .prepare(
          `UPDATE starter_orders SET subscription_status = 'ended'
            WHERE id = ? AND kind = 'subscription'
              AND NOT EXISTS (
                SELECT 1 FROM starter_active_service_windows w
                 WHERE w.order_id = ? AND w.status = 'active' AND w.expires_at > ?
              )
              AND ${appliedGuard}`,
        )
        .bind(record.orderId, record.orderId, nowEpoch, record.id),
    )
  }

  // Read exact reclaimed credits directly from starter_credit_ledger populated by starter_reclaim_batch
  // inside the same atomic batch (eliminating any stale JS pre-read race).
  const reclaimedSubquery =
    "COALESCE((SELECT l.units FROM starter_credit_ledger l WHERE l.batch_id = ? AND l.action = 'reclaim'), 0)"

  // Run guarded code-status update and guarded audit insert BEFORE flipping record.status -> 'revoked'
  // so a concurrent second revoke sees 0 matching applied rows, writes zero duplicate audit entries, and returns 409.
  stmts.push(
    db
      .prepare(
        `UPDATE starter_redeem_codes
            SET status = 'revoked',
                revoked_at = ?,
                revoked_by = ?,
                revoke_reason = ?
          WHERE code = ?
            AND EXISTS (SELECT 1 FROM starter_redeem_records WHERE id = ? AND status = 'applied')`,
      )
      .bind(nowEpoch, principal.actorId, reason, record.code, record.id),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         SELECT ?, ?, 'redeem_record_revoke', 'redeem_record', ?,
                json_object(
                  'code', ?,
                  'batchNo', ?,
                  'accountId', ?,
                  'kind', ?,
                  'reclaimedCredits', ${reclaimedSubquery},
                  'revokedWindows', ?,
                  'stoppedOnInUseWindow', CASE WHEN ? = 1 THEN json('true') ELSE json('false') END,
                  'reason', ?
                ),
                ?
          WHERE EXISTS (SELECT 1 FROM starter_redeem_records WHERE id = ? AND status = 'applied')`,
      )
      .bind(
        auditId,
        principal.actorId,
        record.id,
        record.code,
        record.batchNo,
        record.accountId,
        record.kind,
        record.chargeId,
        revokedWindows,
        stoppedOnInUseWindow ? 1 : 0,
        reason,
        nowEpoch,
        record.id,
      ),
  )
  const recordUpdateIndex = stmts.length
  stmts.push(
    db
      .prepare(
        `UPDATE starter_redeem_records
            SET status = 'revoked',
                revoked_at = ?,
                revoked_by = ?,
                revoke_reason = ?,
                reclaimed_credits = ${reclaimedSubquery}
          WHERE id = ? AND status = 'applied'`,
      )
      .bind(nowEpoch, principal.actorId, reason, record.chargeId, record.id),
  )

  let batchResults: Array<{ meta?: { changes?: number } }>
  try {
    batchResults = await db.batch<{ meta?: { changes?: number } }>(stmts)
  } catch (error) {
    if (error instanceof Error && error.message.includes('batch_in_use_cannot_revise')) {
      throw new AdminOperationError(
        'batch_in_use_retry',
        'A subsequent service window became active while revoking; please retry.',
        409,
      )
    }
    throw error
  }
  const updatedRows = Number(batchResults[recordUpdateIndex]?.meta?.changes ?? 0)
  if (updatedRows === 0) {
    throw new AdminOperationError('already_revoked', 'Redeem record is already revoked', 409)
  }

  const persisted = await db
    .prepare('SELECT reclaimed_credits AS reclaimedCredits FROM starter_redeem_records WHERE id = ?')
    .bind(record.id)
    .first<{ reclaimedCredits: number }>()
  const reclaimedCredits = Number(persisted?.reclaimedCredits ?? 0)

  return {
    ok: true,
    recordId: record.id,
    reclaimedCredits,
    revokedWindows,
    stoppedOnInUseWindow,
    auditId,
  }
}

export interface AccountRedeemHistoryItem {
  readonly id: string
  readonly code: string
  readonly batchName: string
  readonly kind: 'credits' | 'subscription'
  readonly creditsGranted: number
  readonly planSku: string | null
  readonly periodStarts: number | null
  readonly periodExpires: number | null
  readonly status: 'applied' | 'revoked'
  readonly createdAt: number
  readonly revokedAt: number | null
}

export async function listAccountRedeemHistory(
  db: Database,
  context: AccountContext,
): Promise<AccountRedeemHistoryItem[]> {
  owner(context)
  const guard = scopeGuard(context)
  try {
    const res = await sql(
      db,
      `SELECT
          r.id,
          r.code,
          b.name AS batchName,
          r.kind,
          r.credits_granted AS creditsGranted,
          r.plan_sku AS planSku,
          r.period_starts AS periodStarts,
          r.period_expires AS periodExpires,
          r.status,
          r.created_at AS createdAt,
          r.revoked_at AS revokedAt
        FROM starter_redeem_records r
        JOIN starter_redeem_batches b ON b.batch_no = r.batch_no
       WHERE r.account_id = ? AND ${guard.condition}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT 50`,
      context.accountId,
      ...guard.values,
    ).all<AccountRedeemHistoryItem>()
    return res.results.map(item => ({
      ...item,
      creditsGranted: Number(item.creditsGranted),
    }))
  } catch (error) {
    if (isMissingRedeemTable(error)) return []
    throw error
  }
}

export const redeemTimelineProvider: AdminTimelineProvider = {
  id: 'commerce-redeem',
  kindRank: 35,
  supportedKinds: ['redeem_applied', 'redeem_revoked'],
  async fetchEvents(query: TimelineQuery, env: Record<string, unknown>): Promise<TimelineEvent[]> {
    const db = env.COMMERCE_DB as AdminDatabase | undefined
    if (!db) return []
    const accountIds = Array.from(
      new Set([
        ...(query.accountId ? [query.accountId] : []),
        ...(query.accountIds ?? []),
      ].filter(Boolean)),
    )
    if (!accountIds.length) return []
    const dir = query.direction === 'asc' ? 'ASC' : 'DESC'
    const boundarySec =
      typeof query.boundaryMs === 'number'
        ? dir === 'ASC'
          ? Math.floor(query.boundaryMs / 1000)
          : Math.ceil(query.boundaryMs / 1000)
        : null
    try {
      type RedeemTimelineRow = {
        id: string
        code: string
        batchNo: string
        batchName: string
        kind: 'credits' | 'subscription'
        creditsGranted: number
        planSku: string | null
        status: string
        createdAt: number
        revokedAt: number | null
        revokeReason: string | null
        reclaimedCredits: number
      }
      const perQueryLimit = Math.min(1000, Math.max(1, query.limit))
      const accountChunks = chunkByD1Params(accountIds, 1, 4)
      const collectedRows: RedeemTimelineRow[] = []
      const seenIds = new Set<string>()
      for (const chunk of accountChunks) {
        const placeholders = chunk.map(() => '?').join(', ')
        const conditions = [`r.account_id IN (${placeholders})`]
        const params: (string | number)[] = [...chunk]
        if (boundarySec !== null) {
          conditions.push(
            dir === 'ASC'
              ? '(r.created_at >= ? OR (r.revoked_at IS NOT NULL AND r.revoked_at >= ?))'
              : '(r.created_at <= ? OR (r.revoked_at IS NOT NULL AND r.revoked_at <= ?))',
          )
          params.push(boundarySec, boundarySec)
        }
        params.push(perQueryLimit)
        const res = await db
          .prepare(
            `SELECT
                r.id,
                r.code,
                r.batch_no AS batchNo,
                b.name AS batchName,
                r.kind,
                r.credits_granted AS creditsGranted,
                r.plan_sku AS planSku,
                r.status,
                r.created_at AS createdAt,
                r.revoked_at AS revokedAt,
                r.revoke_reason AS revokeReason,
                r.reclaimed_credits AS reclaimedCredits
              FROM starter_redeem_records r
              JOIN starter_redeem_batches b ON b.batch_no = r.batch_no
             WHERE ${conditions.join(' AND ')}
             ORDER BY r.created_at ${dir}, r.id ${dir}
             LIMIT ?`,
          )
          .bind(...params)
          .all<RedeemTimelineRow>()
        for (const row of res.results) {
          if (!seenIds.has(row.id)) {
            seenIds.add(row.id)
            collectedRows.push(row)
          }
        }
      }

      const events: TimelineEvent[] = []
      for (const row of collectedRows) {
        events.push({
          id: `redeem:applied:${row.id}`,
          kind: 'redeem_applied',
          timestampMs: Number(row.createdAt) * 1000,
          kindRank: 35,
          title: row.kind === 'credits' ? `Redeemed +${row.creditsGranted} credits` : `Redeemed plan ${row.planSku ?? ''}`,
          summary: `${row.batchName} (${row.code})`,
          href: `/admin/redeem?tab=records&search=${encodeURIComponent(row.code)}`,
          meta: {
            recordId: row.id,
            batchNo: row.batchNo,
            code: row.code,
            kind: row.kind,
            creditsGranted: Number(row.creditsGranted),
            planSku: row.planSku,
            status: row.status,
          },
        })
        if (row.revokedAt) {
          events.push({
            id: `redeem:revoked:${row.id}`,
            kind: 'redeem_revoked',
            timestampMs: Number(row.revokedAt) * 1000,
            kindRank: 36,
            title: `Redeem revoked (${row.code})`,
            summary: row.revokeReason ?? `Reclaimed ${row.reclaimedCredits} credits`,
            href: `/admin/redeem?tab=records&search=${encodeURIComponent(row.code)}`,
            meta: {
              recordId: row.id,
              batchNo: row.batchNo,
              code: row.code,
              reclaimedCredits: Number(row.reclaimedCredits),
              reason: row.revokeReason,
            },
          })
        }
      }
      events.sort((a, b) => {
        const diff = a.timestampMs - b.timestampMs || (a.kindRank ?? 35) - (b.kindRank ?? 35) || a.id.localeCompare(b.id)
        return dir === 'ASC' ? diff : -diff
      })
      return events
    } catch (error) {
      if (isMissingRedeemTable(error)) return []
      throw error
    }
  },
}

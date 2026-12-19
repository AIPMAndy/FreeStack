import {
  AdminOperationError,
  type AdminChannel,
  type AdminDatabase,
  type AdminPrincipal,
} from './contracts.ts'
import { computeExecutionId, computeInputHash } from './crypto.ts'

export type AdminExecutionStatus = 'pending' | 'completed' | 'failed' | 'unknown' | 'awaiting_approval'

export interface ExecutionRow {
  readonly id: string
  readonly actorId: string
  readonly agentId: string | null
  readonly keyId: string
  readonly channel: AdminChannel
  readonly operationId: string
  readonly targetId: string | null
  readonly idempotencyKey: string
  readonly inputHash: string
  readonly quotaUnits: number
  readonly status: AdminExecutionStatus
  readonly httpStatus: number | null
  readonly responseJson: string | null
  readonly approvalId: string | null
  readonly createdAt: number
  readonly completedAt: number | null
}

export interface AtomicQuotaGate {
  readonly kind: 'credits_24h' | 'bans_1h'
  readonly units: number
  readonly limit: number
}

export type ReservationOutcome =
  | {
      readonly outcome: 'reserved'
      readonly executionId: string
      readonly inputHash: string
    }
  | {
      readonly outcome: 'replayed'
      readonly executionId: string
      readonly httpStatus: number
      readonly body: unknown
      readonly status: AdminExecutionStatus
      readonly approvalId: string | null
    }
  | {
      readonly outcome: 'quota_exceeded'
      readonly executionId: string
      readonly inputHash: string
      readonly reason: string
    }

const SELECT_EXECUTION_BY_ID = `SELECT id, actor_id AS actorId, agent_id AS agentId, key_id AS keyId,
       channel, operation_id AS operationId, target_id AS targetId, idempotency_key AS idempotencyKey,
       input_hash AS inputHash, quota_units AS quotaUnits, status, http_status AS httpStatus,
       response_json AS responseJson, approval_id AS approvalId, created_at AS createdAt, completed_at AS completedAt
  FROM starter_admin_executions
 WHERE id = ?
 LIMIT 1`

function safeParseJson(text: string | null): unknown {
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

async function resolveExistingExecution(
  db: AdminDatabase,
  executionId: string,
  expectedInputHash: string,
): Promise<ReservationOutcome | null> {
  const existing = await db.prepare(SELECT_EXECUTION_BY_ID).bind(executionId).first<ExecutionRow>()
  if (!existing) return null

  if (existing.inputHash !== expectedInputHash) {
    throw new AdminOperationError(
      'idempotency_input_mismatch',
      'This Idempotency-Key was already used with a different input payload.',
      409,
      { requestId: existing.id },
    )
  }

  if (existing.status === 'pending' || existing.status === 'unknown' || !existing.responseJson) {
    throw new AdminOperationError(
      'execution_in_progress_or_unknown',
      existing.status === 'unknown'
        ? 'Previous execution outcome is unknown. Inspect the target resource before retrying with a fresh Idempotency-Key.'
        : 'An execution with this Idempotency-Key is currently in progress.',
      409,
      { requestId: existing.id, executionStatus: existing.status },
    )
  }

  return {
    outcome: 'replayed',
    executionId: existing.id,
    httpStatus: existing.httpStatus ?? (existing.status === 'awaiting_approval' ? 202 : 200),
    body: safeParseJson(existing.responseJson),
    status: existing.status,
    approvalId: existing.approvalId,
  }
}

/**
 * Reserve-before-run idempotency gate with optional atomic concurrent quota enforcement.
 * For `credits_24h` and `bans_1h`, a single conditional INSERT checks both already-settled ledger/audit totals
 * AND in-flight `pending` executions so parallel requests can never race past the configured quota ceiling.
 */
export async function reserveWriteExecution(options: {
  readonly db: AdminDatabase
  readonly secret: string
  readonly principal: AdminPrincipal
  readonly channel: AdminChannel
  readonly operationId: string
  readonly targetId: string | null
  readonly idempotencyKey: string
  readonly canonicalInputJson: string
  readonly nowEpoch: number
  readonly quotaGate?: AtomicQuotaGate
}): Promise<ReservationOutcome> {
  const { db, secret, principal, channel, operationId, targetId, idempotencyKey, canonicalInputJson, nowEpoch, quotaGate } =
    options
  const keyId = principal.kind === 'admin_agent' ? principal.keyId : 'session'
  const agentId = principal.kind === 'admin_agent' ? principal.agentId : null
  const executionId = await computeExecutionId(principal.actorId, keyId, operationId, idempotencyKey)
  const inputHash = await computeInputHash(secret, operationId, canonicalInputJson)

  if (!quotaGate || principal.kind !== 'admin_agent') {
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO starter_admin_executions(
           id, actor_id, agent_id, key_id, channel, operation_id, target_id,
           idempotency_key, input_hash, quota_units, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .bind(
        executionId,
        principal.actorId,
        agentId,
        keyId,
        channel,
        operationId,
        targetId,
        idempotencyKey,
        inputHash,
        0,
        nowEpoch,
      )
      .run()

    if ((res.meta?.changes ?? 0) === 1) {
      return { outcome: 'reserved', executionId, inputHash }
    }
    const existing = await resolveExistingExecution(db, executionId, inputHash)
    if (existing) return existing
    throw new AdminOperationError('idempotency_conflict', 'Execution reservation conflict.', 409, {
      requestId: executionId,
    })
  }

  // Atomic concurrent quota check + reservation in one SQL statement (zero TOCTOU race).
  let res: { meta?: { changes?: number } }
  if (quotaGate.kind === 'credits_24h') {
    const windowStart = nowEpoch - 86_400
    res = await db
      .prepare(
        `INSERT OR IGNORE INTO starter_admin_executions(
           id, actor_id, agent_id, key_id, channel, operation_id, target_id,
           idempotency_key, input_hash, quota_units, status, created_at
         )
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?
          WHERE (
            COALESCE((
              SELECT SUM(ABS(delta))
                FROM starter_admin_credit_adjustments
               WHERE actor = ? AND created >= ?
            ), 0)
            + COALESCE((
              SELECT SUM(quota_units)
                FROM starter_admin_executions
               WHERE agent_id = ?
                 AND operation_id = 'users.credits.adjust'
                 AND (
                   status IN ('pending', 'unknown')
                   OR (status = 'completed' AND approval_id IS NOT NULL)
                 )
                 AND COALESCE(completed_at, created_at) >= ?
            ), 0)
            + ?
          ) <= ?`,
      )
      .bind(
        executionId,
        principal.actorId,
        agentId,
        keyId,
        channel,
        operationId,
        targetId,
        idempotencyKey,
        inputHash,
        quotaGate.units,
        nowEpoch,
        principal.actorId,
        windowStart,
        agentId,
        windowStart,
        quotaGate.units,
        quotaGate.limit,
      )
      .run()
  } else {
    const windowStart = nowEpoch - 3_600
    res = await db
      .prepare(
        `INSERT OR IGNORE INTO starter_admin_executions(
           id, actor_id, agent_id, key_id, channel, operation_id, target_id,
           idempotency_key, input_hash, quota_units, status, created_at
         )
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?
          WHERE (
            COALESCE((
              SELECT COUNT(*)
                FROM starter_admin_audit
               WHERE actor = ? AND action IN ('user_ban', 'user_unban') AND created >= ?
            ), 0)
            + COALESCE((
              SELECT SUM(quota_units)
                FROM starter_admin_executions
               WHERE agent_id = ?
                 AND operation_id IN ('users.ban', 'users.unban')
                 AND (
                   status IN ('pending', 'unknown')
                   OR (status = 'completed' AND approval_id IS NOT NULL)
                 )
                 AND COALESCE(completed_at, created_at) >= ?
            ), 0)
            + ?
          ) <= ?`,
      )
      .bind(
        executionId,
        principal.actorId,
        agentId,
        keyId,
        channel,
        operationId,
        targetId,
        idempotencyKey,
        inputHash,
        quotaGate.units,
        nowEpoch,
        principal.actorId,
        windowStart,
        agentId,
        windowStart,
        quotaGate.units,
        quotaGate.limit,
      )
      .run()
  }

  if ((res.meta?.changes ?? 0) === 1) {
    return { outcome: 'reserved', executionId, inputHash }
  }

  // Distinguish idempotent duplicate vs genuine quota exhaustion.
  const existing = await resolveExistingExecution(db, executionId, inputHash)
  if (existing) return existing

  // Quota exceeded: still reserve the execution row with quota_units=0 so approval enqueue can reference it atomically.
  const reserveForApproval = await db
    .prepare(
      `INSERT OR IGNORE INTO starter_admin_executions(
         id, actor_id, agent_id, key_id, channel, operation_id, target_id,
         idempotency_key, input_hash, quota_units, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?)`,
    )
    .bind(
      executionId,
      principal.actorId,
      agentId,
      keyId,
      channel,
      operationId,
      targetId,
      idempotencyKey,
      inputHash,
      nowEpoch,
    )
    .run()

  if ((reserveForApproval.meta?.changes ?? 0) !== 1) {
    const raced = await resolveExistingExecution(db, executionId, inputHash)
    if (raced) return raced
  }

  const reason =
    quotaGate.kind === 'credits_24h'
      ? `24-hour cumulative credit adjustment quota (${quotaGate.limit}) would be exceeded by +${quotaGate.units}.`
      : `Hourly user ban quota (${quotaGate.limit}) reached; human approval required.`

  return { outcome: 'quota_exceeded', executionId, inputHash, reason }
}

export async function finalizeWriteExecution(options: {
  readonly db: AdminDatabase
  readonly executionId: string
  readonly status: 'completed' | 'failed'
  readonly httpStatus: number
  readonly responseBody: unknown
  readonly nowEpoch: number
  readonly auditRecord?: {
    readonly actor: string
    readonly action: string
    readonly targetType: string
    readonly targetId: string
    readonly detail: Record<string, unknown>
  } | null
}): Promise<void> {
  const statements = [
    options.db
      .prepare(
        `UPDATE starter_admin_executions
            SET status = ?, http_status = ?, response_json = ?, completed_at = ?
          WHERE id = ?`,
      )
      .bind(
        options.status,
        options.httpStatus,
        JSON.stringify(options.responseBody),
        options.nowEpoch,
        options.executionId,
      ),
  ]

  if (options.auditRecord) {
    statements.push(
      options.db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          options.auditRecord.actor,
          options.auditRecord.action,
          options.auditRecord.targetType,
          options.auditRecord.targetId,
          JSON.stringify(options.auditRecord.detail),
          options.nowEpoch,
        ),
    )
  }

  await options.db.batch(statements)
}

export async function markExecutionUnknown(
  db: AdminDatabase,
  executionId: string,
  nowEpoch: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE starter_admin_executions
          SET status = 'unknown', http_status = 500, response_json = NULL, completed_at = ?
        WHERE id = ?`,
    )
    .bind(nowEpoch, executionId)
    .run()
    .catch(() => {})
}

export interface ExecutionListItem {
  readonly id: string
  readonly actorId: string
  readonly agentId: string | null
  readonly agentName: string | null
  readonly keyId: string
  readonly channel: AdminChannel
  readonly operationId: string
  readonly targetId: string | null
  readonly status: AdminExecutionStatus
  readonly httpStatus: number | null
  readonly approvalId: string | null
  readonly createdAt: number
  readonly completedAt: number | null
}

/**
 * Lists execution records without exposing `input_hash` or raw `response_json`.
 * Agents can only inspect their own execution history; human administrators may filter all records.
 */
export async function listAdminExecutions(
  db: AdminDatabase,
  principal: AdminPrincipal,
  input: {
    readonly requestId?: string
    readonly agentId?: string
    readonly operationId?: string
    readonly status?: AdminExecutionStatus
    readonly channel?: AdminChannel
    readonly page?: number
    readonly pageSize?: number
  },
): Promise<{
  readonly items: readonly ExecutionListItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}> {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25))
  const offset = (page - 1) * pageSize

  const conditions: string[] = []
  const params: unknown[] = []

  if (principal.kind === 'admin_agent') {
    conditions.push('e.agent_id = ?')
    params.push(principal.agentId)
  } else if (input.agentId?.trim()) {
    conditions.push('e.agent_id = ?')
    params.push(input.agentId.trim())
  }

  if (input.requestId?.trim()) {
    conditions.push('e.id = ?')
    params.push(input.requestId.trim())
  }
  if (input.operationId?.trim()) {
    conditions.push('e.operation_id = ?')
    params.push(input.operationId.trim())
  }
  if (input.status) {
    conditions.push('e.status = ?')
    params.push(input.status)
  }
  if (input.channel) {
    conditions.push('e.channel = ?')
    params.push(input.channel)
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

  try {
    const [countRow, rowsRes] = await Promise.all([
      db
        .prepare(`SELECT COUNT(*) AS total FROM starter_admin_executions e ${where}`)
        .bind(...params)
        .first<{ total: number }>(),
      db
        .prepare(
          `SELECT e.id, e.actor_id AS actorId, e.agent_id AS agentId, a.name AS agentName,
                  e.key_id AS keyId, e.channel, e.operation_id AS operationId, e.target_id AS targetId,
                  e.status, e.http_status AS httpStatus, e.approval_id AS approvalId,
                  e.created_at AS createdAt, e.completed_at AS completedAt
             FROM starter_admin_executions e
             LEFT JOIN starter_admin_agents a ON a.id = e.agent_id
             ${where}
            ORDER BY e.created_at DESC, e.id DESC
            LIMIT ? OFFSET ?`,
        )
        .bind(...params, pageSize, offset)
        .all<ExecutionListItem>(),
    ])

    return {
      items: rowsRes.results,
      total: Number(countRow?.total ?? 0),
      page,
      pageSize,
    }
  } catch (error) {
    if (error instanceof Error && /no such table:\s*(?:main\.)?starter_admin_executions/i.test(error.message)) {
      return { items: [], total: 0, page, pageSize }
    }
    throw error
  }
}

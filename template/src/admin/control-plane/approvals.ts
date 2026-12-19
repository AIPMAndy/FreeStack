import { createOpsNotifyDispatcher } from '../ops-notify.ts'
import { createAdminRuntimeConfigStore } from '../settings-test.ts'
import { assertWithinCeiling, matchPermission } from './ceiling.ts'
import {
  AdminOperationError,
  type AdminControlPlaneEnv,
  type AdminDatabase,
  type AdminExecutionContext,
  type AdminPrincipal,
} from './contracts.ts'
import { computeInputHash, constantTimeEquals } from './crypto.ts'
import type { OpsNotifyDispatcher } from './notify-port.ts'
import {
  assertApprovalInputContainsNoSecrets,
  parseStoredAgentCapabilities,
  parseStoredAgentPolicy,
} from './policy.ts'
import type { AdminOperationRegistry } from './registry.ts'

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'executed'
  | 'failed'
  | 'unknown'
  | 'expired'

export interface ApprovalRecord {
  readonly id: string
  readonly executionId: string
  readonly agentId: string
  readonly agentName: string | null
  readonly keyId: string
  readonly operationId: string
  readonly targetId: string | null
  readonly risk: 'medium' | 'high'
  readonly reason: string
  readonly inputJson: string
  readonly inputHash: string
  readonly status: ApprovalStatus
  readonly expiresAt: number
  readonly decidedBy: string | null
  readonly decisionNote: string | null
  readonly decidedAt: number | null
  readonly executedAt: number | null
  readonly resultJson: string | null
  readonly auditId: string | null
  readonly createdAt: number
}

export interface ApprovalPublicView {
  readonly id: string
  readonly executionId: string
  readonly agentId: string
  readonly agentName: string | null
  readonly keyId: string
  readonly operationId: string
  readonly targetId: string | null
  readonly risk: 'medium' | 'high'
  readonly reason: string
  readonly input: unknown
  readonly status: ApprovalStatus
  readonly expiresAt: number
  readonly decidedBy: string | null
  readonly decisionNote: string | null
  readonly decidedAt: number | null
  readonly executedAt: number | null
  readonly result: unknown
  readonly auditId: string | null
  readonly createdAt: number
}

function safeParseJson(text: string | null): unknown {
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function toPublicView(row: ApprovalRecord, nowEpoch: number): ApprovalPublicView {
  const effectiveStatus: ApprovalStatus =
    row.status === 'pending' && row.expiresAt <= nowEpoch ? 'expired' : row.status
  return {
    id: row.id,
    executionId: row.executionId,
    agentId: row.agentId,
    agentName: row.agentName,
    keyId: row.keyId,
    operationId: row.operationId,
    targetId: row.targetId,
    risk: row.risk,
    reason: row.reason,
    input: safeParseJson(row.inputJson),
    status: effectiveStatus,
    expiresAt: row.expiresAt,
    decidedBy: row.decidedBy,
    decisionNote: row.decisionNote,
    decidedAt: row.decidedAt,
    executedAt: row.executedAt,
    result: safeParseJson(row.resultJson),
    auditId: row.auditId,
    createdAt: row.createdAt,
  }
}

export function resolveOpsNotifyDispatcher(
  db: AdminDatabase | null,
  env: AdminControlPlaneEnv,
  fetcher: typeof fetch = fetch,
  explicit?: OpsNotifyDispatcher,
): OpsNotifyDispatcher {
  if (explicit) return explicit
  const store = createAdminRuntimeConfigStore(env as Record<string, unknown>, db)
  return createOpsNotifyDispatcher(store, fetcher)
}

export interface EnqueueApprovalResult {
  readonly status: 'approval_required'
  readonly approvalId: string
  readonly requestId: string
  readonly operationId: string
  readonly risk: 'medium' | 'high'
  readonly reason: string
  readonly expiresAt: number
  readonly reviewUrl: string
}

/**
 * Enqueues a high-risk or over-quota Agent mutation into `starter_admin_approvals`,
 * atomically updates `starter_admin_executions` + immutable `starter_admin_audit`,
 * and dispatches an async Ops Notify alert via `waitUntil`.
 */
export async function enqueueApproval(options: {
  readonly db: AdminDatabase
  readonly env: AdminControlPlaneEnv
  readonly origin: string
  readonly executionId: string
  readonly principal: Extract<AdminPrincipal, { kind: 'admin_agent' }>
  readonly agentName?: string
  readonly operationId: string
  readonly targetId: string | null
  readonly risk: 'medium' | 'high'
  readonly reason: string
  readonly parsedInput: unknown
  readonly canonicalInputJson: string
  readonly inputHash: string
  readonly nowEpoch: number
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly fetchImpl?: typeof fetch
  readonly opsNotifier?: OpsNotifyDispatcher
}): Promise<EnqueueApprovalResult> {
  // Defense-in-depth P0 check: plaintext secrets must NEVER enter starter_admin_approvals.input_json.
  assertApprovalInputContainsNoSecrets(options.operationId, options.parsedInput)

  const approvalId = `apr_${crypto.randomUUID().replaceAll('-', '')}`
  const ttl = Math.max(300, Math.min(options.principal.policy.approvalTtlSeconds, 604_800))
  const expiresAt = options.nowEpoch + ttl
  const reviewUrl = `${options.origin}/admin/agents?tab=approvals&id=${encodeURIComponent(approvalId)}`
  const cleanReason = options.reason.trim().slice(0, 200)

  const responsePayload: EnqueueApprovalResult = {
    status: 'approval_required',
    approvalId,
    requestId: options.executionId,
    operationId: options.operationId,
    risk: options.risk,
    reason: cleanReason,
    expiresAt,
    reviewUrl,
  }

  const auditId = crypto.randomUUID()
  await options.db.batch([
    options.db
      .prepare(
        `INSERT INTO starter_admin_approvals(
           id, execution_id, agent_id, key_id, operation_id, target_id,
           risk, reason, input_json, input_hash, status, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .bind(
        approvalId,
        options.executionId,
        options.principal.agentId,
        options.principal.keyId,
        options.operationId,
        options.targetId,
        options.risk,
        cleanReason,
        options.canonicalInputJson,
        options.inputHash,
        expiresAt,
        options.nowEpoch,
      ),
    options.db
      .prepare(
        `UPDATE starter_admin_executions
            SET status = 'awaiting_approval', http_status = 202,
                approval_id = ?, response_json = ?, completed_at = ?
          WHERE id = ?`,
      )
      .bind(approvalId, JSON.stringify(responsePayload), options.nowEpoch, options.executionId),
    options.db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'approval_requested', 'approval', ?, ?, ?)`,
      )
      .bind(
        auditId,
        options.principal.actorId,
        approvalId,
        JSON.stringify({
          requestId: options.executionId,
          agentId: options.principal.agentId,
          keyId: options.principal.keyId,
          operationId: options.operationId,
          targetId: options.targetId,
          risk: options.risk,
          reason: cleanReason,
          expiresAt,
        }),
        options.nowEpoch,
      ),
  ])

  let agentName = options.agentName
  if (!agentName) {
    const row = await options.db
      .prepare('SELECT name FROM starter_admin_agents WHERE id = ? LIMIT 1')
      .bind(options.principal.agentId)
      .first<{ name: string }>()
      .catch(() => null)
    agentName = row?.name ?? options.principal.agentId
  }

  const notifier = resolveOpsNotifyDispatcher(
    options.db,
    options.env,
    options.fetchImpl ?? fetch,
    options.opsNotifier,
  )
  const notifyPromise = notifier
    .notifyApprovalPending({
      approvalId,
      agentName,
      operationId: options.operationId,
      targetId: options.targetId,
      reason: cleanReason,
      risk: options.risk,
      reviewUrl,
      expiresAt,
    })
    .catch(() => {})

  if (options.waitUntil) {
    options.waitUntil(notifyPromise)
  } else {
    void notifyPromise
  }

  return responsePayload
}

function cleanDecisionNote(raw: unknown, required = false): string {
  if (raw === undefined || raw === null || raw === '') {
    if (required) {
      throw new AdminOperationError('invalid_note', 'Decision note must be 2..200 characters.', 400)
    }
    return ''
  }
  if (typeof raw !== 'string') {
    throw new AdminOperationError('invalid_note', 'Decision note must be a string.', 400)
  }
  const trimmed = raw.trim()
  if ((required && trimmed.length < 2) || trimmed.length > 200 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new AdminOperationError('invalid_note', 'Decision note must be 2..200 printable characters.', 400)
  }
  return trimmed
}

/**
 * Atomically claims a pending approval (`WHERE id = ? AND status = 'pending' AND expires_at > ?`),
 * verifies HMAC integrity of `input_json`, executes the queued operation via `AdminOperationRegistry`,
 * and converges both `starter_admin_approvals` and `starter_admin_executions` to a durable terminal state.
 */
export async function approveAndExecuteApproval(options: {
  readonly db: AdminDatabase
  readonly env: AdminControlPlaneEnv
  readonly secret: string
  readonly origin: string
  readonly environment: 'test' | 'live'
  readonly registry: AdminOperationRegistry
  readonly approver: Exclude<AdminPrincipal, { kind: 'admin_agent' }>
  readonly approvalId: string
  readonly note?: string
  readonly nowEpoch: number
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly fetchImpl?: typeof fetch
}): Promise<{
  readonly ok: boolean
  readonly approval: ApprovalPublicView
  readonly output?: unknown
  readonly error?: string
  readonly auditId?: string
}> {
  const { db, env, secret, origin, environment, registry, approver, approvalId, nowEpoch } = options
  if (!matchPermission('admin.approvals.decide', approver.capabilities)) {
    throw new AdminOperationError('forbidden', 'Missing required capability admin.approvals.decide.', 403)
  }
  const decisionNote = cleanDecisionNote(options.note, false)

  const existing = await db
    .prepare(
      `SELECT ap.id, ap.execution_id AS executionId, ap.agent_id AS agentId, ag.name AS agentName,
              ap.key_id AS keyId, ap.operation_id AS operationId, ap.target_id AS targetId,
              ap.risk, ap.reason, ap.input_json AS inputJson, ap.input_hash AS inputHash,
              ap.status, ap.expires_at AS expiresAt, ap.decided_by AS decidedBy,
              ap.decision_note AS decisionNote, ap.decided_at AS decidedAt,
              ap.executed_at AS executedAt, ap.result_json AS resultJson,
              ap.audit_id AS auditId, ap.created_at AS createdAt
         FROM starter_admin_approvals ap
         LEFT JOIN starter_admin_agents ag ON ag.id = ap.agent_id
        WHERE ap.id = ?
        LIMIT 1`,
    )
    .bind(approvalId)
    .first<ApprovalRecord>()

  if (!existing) {
    throw new AdminOperationError('not_found', 'Approval request not found.', 404)
  }

  const spec = registry.get(existing.operationId)
  if (!spec) {
    throw new AdminOperationError('unknown_operation', `Operation '${existing.operationId}' is no longer registered.`, 400)
  }

  // Enforce permission ceiling: human approver must themselves hold the target capability.
  assertWithinCeiling(
    approver,
    [spec.capability],
    `Approver lacks capability '${spec.capability}' required to execute '${spec.id}'.`,
  )

  // Verify HMAC integrity BEFORE claiming the approval row.
  const expectedHash = await computeInputHash(secret, existing.operationId, existing.inputJson)
  if (!constantTimeEquals(expectedHash, existing.inputHash)) {
    throw new AdminOperationError(
      'approval_integrity_mismatch',
      'Stored approval payload failed HMAC integrity verification.',
      409,
    )
  }

  // Defense-in-depth: re-verify stored approval payload contains no restricted/secret setting keys before claiming.
  const parsedPayload = safeParseJson(existing.inputJson)
  assertApprovalInputContainsNoSecrets(existing.operationId, parsedPayload)

  // Re-verify latest agent policy & capabilities before claiming: if readOnlyMode was enabled or the
  // required capability was revoked since enqueue, converge the pending approval to rejected (409).
  const latestAgent = await db
    .prepare(
      `SELECT capabilities_json AS capabilitiesJson, policy_json AS policyJson, disabled_at AS disabledAt
         FROM starter_admin_agents
        WHERE id = ?
        LIMIT 1`,
    )
    .bind(existing.agentId)
    .first<{ capabilitiesJson: string; policyJson: string; disabledAt: number | null }>()

  if (!latestAgent || latestAgent.disabledAt !== null) {
    throw new AdminOperationError(
      'agent_disabled',
      'Cannot approve a proposal originated by a disabled Admin Agent.',
      409,
    )
  }

  const latestCaps = parseStoredAgentCapabilities(latestAgent.capabilitiesJson)
  const latestPolicy = parseStoredAgentPolicy(latestAgent.policyJson)
  if (latestPolicy.readOnlyMode || !latestCaps.has(spec.capability)) {
    const changedPayload = JSON.stringify({
      error: 'agent_policy_changed',
      reason: latestPolicy.readOnlyMode ? 'read_only_mode_enabled' : 'capability_removed',
    })
    await db
      .batch([
        db
          .prepare(
            `UPDATE starter_admin_approvals
                SET status = 'rejected', decided_by = ?, decision_note = 'agent_policy_changed', decided_at = ?
              WHERE id = ? AND status = 'pending'`,
          )
          .bind(approver.actorId, nowEpoch, approvalId),
        db
          .prepare(
            `UPDATE starter_admin_executions
                SET status = 'failed', http_status = 409, response_json = ?, completed_at = ?
              WHERE id = ? AND status = 'awaiting_approval'`,
          )
          .bind(changedPayload, nowEpoch, existing.executionId),
      ])
      .catch(() => {})
    throw new AdminOperationError(
      'agent_policy_changed',
      latestPolicy.readOnlyMode
        ? 'Originating Admin Agent is now in read-only mode; pending approval was rejected.'
        : `Originating Admin Agent no longer holds required capability '${spec.capability}'; pending approval was rejected.`,
      409,
    )
  }

  // Atomic single-statement claim prevents double execution under concurrent approve clicks and blocks
  // disabled-agent, revoked-key, or concurrent policy/capability downgrade races.
  const claim = await db
    .prepare(
      `UPDATE starter_admin_approvals
          SET status = 'approved', decided_by = ?, decision_note = ?, decided_at = ?
        WHERE id = ?
          AND status = 'pending'
          AND expires_at > ?
          AND EXISTS (
            SELECT 1 FROM starter_admin_agents ag
             WHERE ag.id = starter_admin_approvals.agent_id
               AND ag.disabled_at IS NULL
               AND ag.capabilities_json = ?
               AND ag.policy_json = ?
          )
          AND EXISTS (
            SELECT 1 FROM starter_admin_agent_keys k
             WHERE k.id = starter_admin_approvals.key_id
               AND k.revoked_at IS NULL
               AND (k.expires_at IS NULL OR k.expires_at > ?)
          )`,
    )
    .bind(
      approver.actorId,
      decisionNote || 'Approved by owner',
      nowEpoch,
      approvalId,
      nowEpoch,
      latestAgent.capabilitiesJson,
      latestAgent.policyJson,
      nowEpoch,
    )
    .run()

  if ((claim.meta?.changes ?? 0) !== 1) {
    const agentState = await db
      .prepare('SELECT capabilities_json AS capabilitiesJson, policy_json AS policyJson, disabled_at AS disabledAt FROM starter_admin_agents WHERE id = ? LIMIT 1')
      .bind(existing.agentId)
      .first<{ capabilitiesJson: string; policyJson: string; disabledAt: number | null }>()
    if (!agentState || agentState.disabledAt !== null) {
      throw new AdminOperationError(
        'agent_disabled',
        'Cannot approve a proposal originated by a disabled Admin Agent.',
        409,
      )
    }
    if (
      agentState.capabilitiesJson !== latestAgent.capabilitiesJson ||
      agentState.policyJson !== latestAgent.policyJson
    ) {
      throw new AdminOperationError(
        'agent_policy_changed',
        'Originating Admin Agent policy or capabilities changed concurrently; please refresh.',
        409,
      )
    }
    const keyState = await db
      .prepare('SELECT revoked_at AS revokedAt, expires_at AS expiresAt FROM starter_admin_agent_keys WHERE id = ? LIMIT 1')
      .bind(existing.keyId)
      .first<{ revokedAt: number | null; expiresAt: number | null }>()
    if (keyState && (keyState.revokedAt !== null || (keyState.expiresAt !== null && keyState.expiresAt <= nowEpoch))) {
      throw new AdminOperationError(
        'key_revoked',
        'The originating Admin Agent API key has been revoked or expired.',
        409,
      )
    }
    // Mark expired row explicitly when stale.
    if (existing.status === 'pending' && existing.expiresAt <= nowEpoch) {
      await db
        .prepare("UPDATE starter_admin_approvals SET status = 'expired' WHERE id = ? AND status = 'pending'")
        .bind(approvalId)
        .run()
        .catch(() => {})
      throw new AdminOperationError('approval_expired', 'Approval request has expired.', 409)
    }
    throw new AdminOperationError(
      'approval_already_decided',
      'Approval request was already decided or is no longer pending.',
      409,
    )
  }

  const auditId = crypto.randomUUID()
  const mediaDb =
    ((env.MEDIA_OWNER_DB ?? env.MEDIA_DB ?? db) as AdminDatabase | null) ?? db
  const waitlistDb = ((env.WAITLIST_DB ?? db) as AdminDatabase | null) ?? db

  const execCtx: AdminExecutionContext = {
    requestId: existing.executionId,
    principal: approver,
    channel: 'approval',
    env,
    db,
    waitlistDb,
    mediaDb,
    environment,
    origin,
    nowEpoch,
    waitUntil: options.waitUntil,
    fetch: options.fetchImpl ?? fetch,
    approval: {
      approvalId: existing.id,
      approvedBy: approver.actorId,
    },
    markAuditWritten() {},
  }

  const execInput =
    existing.operationId === 'users.credits.adjust' &&
    parsedPayload &&
    typeof parsedPayload === 'object' &&
    !Array.isArray(parsedPayload) &&
    !(parsedPayload as Record<string, unknown>).requestId
      ? { ...(parsedPayload as Record<string, unknown>), requestId: existing.executionId }
      : parsedPayload

  const approvedQuotaUnits = (() => {
    if (existing.operationId === 'users.credits.adjust' && parsedPayload && typeof parsedPayload === 'object') {
      const p = parsedPayload as { delta?: unknown; previewOnly?: unknown }
      if (p.previewOnly === true) return 0
      const magnitude = Math.abs(Number(p.delta ?? 0))
      return Number.isFinite(magnitude) && magnitude > 0 ? Math.trunc(magnitude) : 0
    }
    if (existing.operationId === 'users.ban' || existing.operationId === 'users.unban') {
      return 1
    }
    return 0
  })()

  try {
    const { output } = await spec.parseAndRun(execInput, execCtx)
    const resultJson = JSON.stringify(output ?? { ok: true })
    await db.batch([
      db
        .prepare(
          `UPDATE starter_admin_approvals
              SET status = 'executed', executed_at = ?, result_json = ?, audit_id = ?
            WHERE id = ?`,
        )
        .bind(nowEpoch, resultJson, auditId, approvalId),
      db
        .prepare(
          `UPDATE starter_admin_executions
              SET status = 'completed', http_status = 200, response_json = ?,
                  quota_units = MAX(quota_units, ?), completed_at = ?
            WHERE id = ?`,
        )
        .bind(resultJson, approvedQuotaUnits, nowEpoch, existing.executionId),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'approval_executed', 'approval', ?, ?, ?)`,
        )
        .bind(
          auditId,
          approver.actorId,
          approvalId,
          JSON.stringify({
            requestId: existing.executionId,
            requestedBy: `agent:${existing.agentId}`,
            agentId: existing.agentId,
            keyId: existing.keyId,
            operationId: existing.operationId,
            targetId: existing.targetId,
            decisionNote: decisionNote || 'Approved by owner',
          }),
          nowEpoch,
        ),
    ])

    const updated: ApprovalRecord = {
      ...existing,
      status: 'executed',
      decidedBy: approver.actorId,
      decisionNote: decisionNote || 'Approved by owner',
      decidedAt: nowEpoch,
      executedAt: nowEpoch,
      resultJson,
      auditId,
    }
    return { ok: true, approval: toPublicView(updated, nowEpoch), output, auditId }
  } catch (error) {
    const expectedStatus =
      error instanceof AdminOperationError
        ? error.status
        : error && typeof error === 'object' && 'status' in error && typeof (error as { status: unknown }).status === 'number'
          ? (error as { status: number }).status
          : null

    if (expectedStatus !== null && expectedStatus >= 400 && expectedStatus < 500) {
      const code =
        error instanceof AdminOperationError
          ? error.code
          : String((error as { code?: unknown }).code ?? 'operation_failed')
      const message = error instanceof Error ? error.message : 'Operation failed.'
      const failurePayload = { error: code, message }
      const failureJson = JSON.stringify(failurePayload)
      await db.batch([
        db
          .prepare(
            `UPDATE starter_admin_approvals
                SET status = 'failed', executed_at = ?, result_json = ?, audit_id = ?
              WHERE id = ?`,
          )
          .bind(nowEpoch, failureJson, auditId, approvalId),
        db
          .prepare(
            `UPDATE starter_admin_executions
                SET status = 'failed', http_status = ?, response_json = ?, completed_at = ?
              WHERE id = ?`,
          )
          .bind(expectedStatus, failureJson, nowEpoch, existing.executionId),
        db
          .prepare(
            `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
             VALUES (?, ?, 'approval_failed', 'approval', ?, ?, ?)`,
          )
          .bind(
            auditId,
            approver.actorId,
            approvalId,
            JSON.stringify({
              requestId: existing.executionId,
              requestedBy: `agent:${existing.agentId}`,
              operationId: existing.operationId,
              error: code,
            }),
            nowEpoch,
          ),
      ])

      const failed: ApprovalRecord = {
        ...existing,
        status: 'failed',
        decidedBy: approver.actorId,
        decisionNote: decisionNote || 'Approved by owner',
        decidedAt: nowEpoch,
        executedAt: nowEpoch,
        resultJson: failureJson,
        auditId,
      }
      return { ok: false, approval: toPublicView(failed, nowEpoch), error: code, auditId }
    }

    // Unexpected crash/timeout: conservatively converge both rows to `unknown` so neither can be blindly replayed.
    await db
      .batch([
        db
          .prepare("UPDATE starter_admin_approvals SET status = 'unknown', executed_at = ? WHERE id = ?")
          .bind(nowEpoch, approvalId),
        db
          .prepare(
            "UPDATE starter_admin_executions SET status = 'unknown', http_status = 500, response_json = NULL, completed_at = ? WHERE id = ?",
          )
          .bind(nowEpoch, existing.executionId),
      ])
      .catch(() => {})
    throw new AdminOperationError(
      'execution_outcome_unknown',
      'Approved execution failed with an unknown outcome. Inspect the target resource before retrying.',
      500,
      { requestId: existing.executionId, approvalId },
    )
  }
}

export async function rejectApproval(options: {
  readonly db: AdminDatabase
  readonly approver: Exclude<AdminPrincipal, { kind: 'admin_agent' }>
  readonly approvalId: string
  readonly note: string
  readonly nowEpoch: number
}): Promise<{ readonly ok: true; readonly approval: ApprovalPublicView; readonly auditId: string }> {
  const { db, approver, approvalId, nowEpoch } = options
  if (!matchPermission('admin.approvals.decide', approver.capabilities)) {
    throw new AdminOperationError('forbidden', 'Missing required capability admin.approvals.decide.', 403)
  }
  const decisionNote = cleanDecisionNote(options.note, true)

  const existing = await db
    .prepare(
      `SELECT ap.id, ap.execution_id AS executionId, ap.agent_id AS agentId, ag.name AS agentName,
              ap.key_id AS keyId, ap.operation_id AS operationId, ap.target_id AS targetId,
              ap.risk, ap.reason, ap.input_json AS inputJson, ap.input_hash AS inputHash,
              ap.status, ap.expires_at AS expiresAt, ap.decided_by AS decidedBy,
              ap.decision_note AS decisionNote, ap.decided_at AS decidedAt,
              ap.executed_at AS executedAt, ap.result_json AS resultJson,
              ap.audit_id AS auditId, ap.created_at AS createdAt
         FROM starter_admin_approvals ap
         LEFT JOIN starter_admin_agents ag ON ag.id = ap.agent_id
        WHERE ap.id = ?
        LIMIT 1`,
    )
    .bind(approvalId)
    .first<ApprovalRecord>()

  if (!existing) {
    throw new AdminOperationError('not_found', 'Approval request not found.', 404)
  }

  const auditId = crypto.randomUUID()
  const rejectionPayload = JSON.stringify({ error: 'approval_rejected', note: decisionNote })
  const auditDetail = JSON.stringify({
    requestId: existing.executionId,
    requestedBy: `agent:${existing.agentId}`,
    operationId: existing.operationId,
    decisionNote,
  })

  // Single atomic D1 batch: conditional claim (including expiry check) + execution convergence + immutable audit log.
  const batchRes = await db.batch([
    db
      .prepare(
        `UPDATE starter_admin_approvals
            SET status = 'rejected', decided_by = ?, decision_note = ?, decided_at = ?, audit_id = ?
          WHERE id = ? AND status = 'pending' AND expires_at > ?`,
      )
      .bind(approver.actorId, decisionNote, nowEpoch, auditId, approvalId, nowEpoch),
    db
      .prepare(
        `UPDATE starter_admin_executions
            SET status = 'failed', http_status = 403, response_json = ?, completed_at = ?
          WHERE id = ?
            AND EXISTS (
              SELECT 1 FROM starter_admin_approvals
               WHERE id = ? AND status = 'rejected' AND audit_id = ?
            )`,
      )
      .bind(rejectionPayload, nowEpoch, existing.executionId, approvalId, auditId),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         SELECT ?, ?, 'approval_rejected', 'approval', ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM starter_admin_approvals
             WHERE id = ? AND status = 'rejected' AND audit_id = ?
          )`,
      )
      .bind(auditId, approver.actorId, approvalId, auditDetail, nowEpoch, approvalId, auditId),
  ])

  const firstChanges =
    batchRes[0] && typeof batchRes[0] === 'object' && 'meta' in batchRes[0]
      ? Number((batchRes[0] as { meta?: { changes?: number } }).meta?.changes ?? 0)
      : 0
  if (firstChanges !== 1) {
    if (existing.status === 'pending' && existing.expiresAt <= nowEpoch) {
      await db
        .prepare("UPDATE starter_admin_approvals SET status = 'expired' WHERE id = ? AND status = 'pending' AND expires_at <= ?")
        .bind(approvalId, nowEpoch)
        .run()
        .catch(() => {})
      throw new AdminOperationError('approval_expired', 'Approval request has expired.', 409)
    }
    throw new AdminOperationError('approval_already_decided', 'Approval request is no longer pending.', 409)
  }

  return {
    ok: true,
    auditId,
    approval: toPublicView(
      {
        ...existing,
        status: 'rejected',
        decidedBy: approver.actorId,
        decisionNote,
        decidedAt: nowEpoch,
        auditId,
      },
      nowEpoch,
    ),
  }
}

export async function listApprovals(
  db: AdminDatabase,
  input: {
    readonly status?: ApprovalStatus | 'all'
    readonly agentId?: string
    readonly page?: number
    readonly pageSize?: number
    readonly nowEpoch?: number
  } = {},
): Promise<{
  readonly items: readonly ApprovalPublicView[]
  readonly total: number
  readonly pendingCount: number
  readonly page: number
  readonly pageSize: number
}> {
  const nowEpoch = input.nowEpoch ?? Math.floor(Date.now() / 1000)
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25))
  const offset = (page - 1) * pageSize

  const conditions: string[] = []
  const params: unknown[] = []

  if (input.status && input.status !== 'all') {
    if (input.status === 'pending') {
      conditions.push("ap.status = 'pending' AND ap.expires_at > ?")
      params.push(nowEpoch)
    } else if (input.status === 'expired') {
      conditions.push("(ap.status = 'expired' OR (ap.status = 'pending' AND ap.expires_at <= ?))")
      params.push(nowEpoch)
    } else {
      conditions.push('ap.status = ?')
      params.push(input.status)
    }
  }
  if (input.agentId?.trim()) {
    conditions.push('ap.agent_id = ?')
    params.push(input.agentId.trim())
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

  try {
    const [countRow, pendingRow, rowsRes] = await Promise.all([
      db
        .prepare(`SELECT COUNT(*) AS total FROM starter_admin_approvals ap ${where}`)
        .bind(...params)
        .first<{ total: number }>(),
      db
        .prepare("SELECT COUNT(*) AS cnt FROM starter_admin_approvals WHERE status = 'pending' AND expires_at > ?")
        .bind(nowEpoch)
        .first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT ap.id, ap.execution_id AS executionId, ap.agent_id AS agentId, ag.name AS agentName,
                  ap.key_id AS keyId, ap.operation_id AS operationId, ap.target_id AS targetId,
                  ap.risk, ap.reason, ap.input_json AS inputJson, ap.input_hash AS inputHash,
                  ap.status, ap.expires_at AS expiresAt, ap.decided_by AS decidedBy,
                  ap.decision_note AS decisionNote, ap.decided_at AS decidedAt,
                  ap.executed_at AS executedAt, ap.result_json AS resultJson,
                  ap.audit_id AS auditId, ap.created_at AS createdAt
             FROM starter_admin_approvals ap
             LEFT JOIN starter_admin_agents ag ON ag.id = ap.agent_id
             ${where}
            ORDER BY ap.created_at DESC, ap.id DESC
            LIMIT ? OFFSET ?`,
        )
        .bind(...params, pageSize, offset)
        .all<ApprovalRecord>(),
    ])

    return {
      items: rowsRes.results.map(row => toPublicView(row, nowEpoch)),
      total: Number(countRow?.total ?? 0),
      pendingCount: Number(pendingRow?.cnt ?? 0),
      page,
      pageSize,
    }
  } catch (error) {
    if (error instanceof Error && /no such table:\s*(?:main\.)?starter_admin_approvals/i.test(error.message)) {
      return { items: [], total: 0, pendingCount: 0, page, pageSize }
    }
    throw error
  }
}

export async function countPendingApprovals(
  db: AdminDatabase | null,
  nowEpoch = Math.floor(Date.now() / 1000),
): Promise<number> {
  if (!db) return 0
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS cnt FROM starter_admin_approvals WHERE status = 'pending' AND expires_at > ?")
      .bind(nowEpoch)
      .first<{ cnt: number }>()
    return Number(row?.cnt ?? 0)
  } catch {
    return 0
  }
}

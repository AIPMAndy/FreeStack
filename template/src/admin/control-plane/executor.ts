import type { RateLimitEnv } from '../../rate-limit.ts'
import { enqueueApproval, type EnqueueApprovalResult } from './approvals.ts'
import { ADMIN_RATE_LIMIT_BUCKETS, enforceAdminRateLimit, resolveAdminDb } from './auth.ts'
import {
  AdminOperationError,
  type AdminChannel,
  type AdminControlPlaneEnv,
  type AdminDatabase,
  type AdminExecutionContext,
  type AdminPrincipal,
} from './contracts.ts'
import { canonicalJson, isValidIdempotencyKey } from './crypto.ts'
import {
  finalizeWriteExecution,
  markExecutionUnknown,
  reserveWriteExecution,
  type AtomicQuotaGate,
} from './idempotency.ts'
import type { OpsNotifyDispatcher } from './notify-port.ts'
import { assertApprovalInputContainsNoSecrets, evaluateOperationPolicy } from './policy.ts'
import type { AdminOperationRegistry } from './registry.ts'

export interface ExecuteControlPlaneRequest {
  readonly registry: AdminOperationRegistry
  readonly operationId: string
  readonly rawInput: unknown
  readonly principal: AdminPrincipal
  readonly agentName?: string
  readonly channel: AdminChannel
  readonly env: AdminControlPlaneEnv & RateLimitEnv
  readonly db?: AdminDatabase | null
  readonly environment?: 'test' | 'live' | null
  readonly origin: string
  readonly idempotencyKey?: string | null
  readonly request?: Request
  readonly writeRateLimitApplied?: boolean
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly fetchImpl?: typeof fetch
  readonly nowEpoch?: number
  readonly opsNotifier?: OpsNotifyDispatcher
}

export interface ExecuteControlPlaneResult {
  readonly ok: boolean
  readonly httpStatus: number
  readonly requestId: string
  readonly replayed: boolean
  readonly data?: unknown
  readonly approval?: EnqueueApprovalResult
  readonly error?: { readonly code: string; readonly message: string; readonly details?: Record<string, unknown> }
}

function resolveOptionalDb(candidate: unknown): AdminDatabase | null {
  if (candidate && typeof candidate === 'object' && 'prepare' in candidate && 'batch' in candidate) {
    return candidate as AdminDatabase
  }
  return null
}

function resolveSecret(env: AdminControlPlaneEnv): string {
  const secret = typeof env.COMMERCE_AUTH_SECRET === 'string' ? env.COMMERCE_AUTH_SECRET : ''
  if (secret.length < 32) {
    throw new AdminOperationError('environment_unavailable', 'Control plane signing secret is not configured.', 503)
  }
  return secret
}

/**
 * Single authoritative execution boundary for all Admin Operations across Web, REST RPC, MCP, and CLI:
 * - Zero fake Request reconstruction: validates `rawInput` once and passes strongly typed input straight to `spec`.
 * - Read operations take the fast path (0 execution/audit writes -> <= 2 D1 RTTs total with RTT #1 auth batch).
 * - Write operations enforce Idempotency-Key reservation, atomic concurrent quotas, secret-free approval escalation,
 *   conservative `unknown` locking on crashes, and append-only immutable `starter_admin_audit` persistence.
 */
export async function executeAdminControlPlane(
  req: ExecuteControlPlaneRequest,
): Promise<ExecuteControlPlaneResult> {
  const spec = req.registry.get(req.operationId)
  if (!spec) {
    throw new AdminOperationError('unknown_operation', `Unknown admin operation '${req.operationId}'.`, 404)
  }

  const nowEpoch = req.nowEpoch ?? Math.floor(Date.now() / 1000)
  const db = req.db !== undefined ? req.db : resolveAdminDb(req.env)
  const waitlistDb = resolveOptionalDb(req.env.WAITLIST_DB) ?? db
  const mediaDb = resolveOptionalDb(req.env.MEDIA_OWNER_DB) ?? resolveOptionalDb(req.env.MEDIA_DB) ?? db
  const environment =
    req.environment !== undefined
      ? req.environment
      : req.env.COMMERCE_MODE === 'test' || req.env.COMMERCE_MODE === 'live'
        ? req.env.COMMERCE_MODE
        : null

  // 1. Validate once into strongly typed domain input (strict additionalProperties: false).
  const { parsedInput, targetId } = spec.validateOnly(req.rawInput)

  // 2. Enforce capability, human_only boundary, dynamic secret-setting guard, and policy quotas.
  const decision = evaluateOperationPolicy(req.principal, spec, parsedInput)

  // 3. Fast path for read-only operations not explicitly routed to approval.
  if (spec.mode === 'read' && decision.decision !== 'require_approval') {
    const requestId = crypto.randomUUID()
    const ctx: AdminExecutionContext = {
      requestId,
      principal: req.principal,
      channel: req.channel,
      env: req.env,
      db,
      waitlistDb,
      mediaDb,
      environment,
      origin: req.origin,
      nowEpoch,
      waitUntil: req.waitUntil,
      request: req.request,
      fetch: req.fetchImpl ?? fetch,
      markAuditWritten() {},
    }
    const { output } = await spec.parseAndRun(parsedInput, ctx)
    return {
      ok: true,
      httpStatus: 200,
      requestId,
      replayed: false,
      data: output,
    }
  }

  // 4. Write operations require bound D1 + valid Idempotency-Key (mandatory for Agents).
  if (!db) {
    throw new AdminOperationError('database_unavailable', 'D1 database is required for write operations.', 503)
  }
  const secret = resolveSecret(req.env)

  const rawKey = typeof req.idempotencyKey === 'string' ? req.idempotencyKey.trim() : ''
  if (req.principal.kind === 'admin_agent') {
    if (spec.mode === 'write' && !isValidIdempotencyKey(rawKey)) {
      throw new AdminOperationError(
        'idempotency_key_required',
        'Write operations require an Idempotency-Key matching /^[A-Za-z0-9_.:-]{8,128}$/.',
        400,
      )
    }
    if (rawKey && !isValidIdempotencyKey(rawKey)) {
      throw new AdminOperationError(
        'invalid_idempotency_key',
        'Idempotency-Key must match /^[A-Za-z0-9_.:-]{8,128}$/.',
        400,
      )
    }
  } else if (rawKey && !isValidIdempotencyKey(rawKey)) {
    throw new AdminOperationError(
      'invalid_idempotency_key',
      'Idempotency-Key must match /^[A-Za-z0-9_.:-]{8,128}$/.',
      400,
    )
  }

  const effectiveIdempotencyKey = rawKey || `web-${crypto.randomUUID()}`
  const canonicalInputJson = canonicalJson(parsedInput)

  // Pre-check before touching DB when policy mandates approval or could escalate on quota exhaustion.
  if (
    req.principal.kind === 'admin_agent' &&
    (decision.decision === 'require_approval' || decision.decision === 'allow_with_quota')
  ) {
    assertApprovalInputContainsNoSecrets(spec.id, parsedInput)
  }

  const quotaGate: AtomicQuotaGate | undefined =
    decision.decision === 'allow_with_quota'
      ? {
          kind: decision.quotaKind,
          units: decision.quotaUnits,
          limit: decision.quotaLimit,
        }
      : undefined

  // 5. Reserve-before-run idempotency + atomic concurrent quota gate.
  const reservation = await reserveWriteExecution({
    db,
    secret,
    principal: req.principal,
    channel: req.channel,
    operationId: spec.id,
    targetId,
    idempotencyKey: effectiveIdempotencyKey,
    canonicalInputJson,
    nowEpoch,
    quotaGate,
  })

  if (
    req.principal.kind === 'admin_agent' &&
    spec.mode === 'write' &&
    req.request &&
    !req.writeRateLimitApplied &&
    reservation.outcome !== 'replayed'
  ) {
    try {
      await enforceAdminRateLimit({
        db,
        env: req.env,
        request: req.request,
        bucket: ADMIN_RATE_LIMIT_BUCKETS.agentWrite,
        subject: req.principal.keyId,
        subjectLimitOverride: req.principal.policy.writeRateLimitPerMin,
        nowEpoch,
      })
    } catch (error) {
      if (reservation.outcome === 'reserved' || reservation.outcome === 'quota_exceeded') {
        const status = error instanceof AdminOperationError ? error.status : 429
        const code = error instanceof AdminOperationError ? error.code : 'rate_limited'
        await finalizeWriteExecution({
          db,
          executionId: reservation.executionId,
          status: 'failed',
          httpStatus: status,
          responseBody: { error: code, message: 'Agent write rate limit exceeded.' },
          nowEpoch,
          auditRecord: null,
        }).catch(() => {})
      }
      throw error
    }
  }

  if (reservation.outcome === 'replayed') {
    if (reservation.status === 'awaiting_approval') {
      return {
        ok: true,
        httpStatus: 202,
        requestId: reservation.executionId,
        replayed: true,
        approval: reservation.body as EnqueueApprovalResult,
      }
    }
    if (reservation.status === 'failed') {
      const bodyObj = (reservation.body ?? {}) as { error?: string; message?: string; details?: Record<string, unknown> }
      return {
        ok: false,
        httpStatus: reservation.httpStatus,
        requestId: reservation.executionId,
        replayed: true,
        error: {
          code: typeof bodyObj.error === 'string' ? bodyObj.error : 'operation_failed',
          message: typeof bodyObj.message === 'string' ? bodyObj.message : 'Previous execution failed.',
          ...(bodyObj.details ? { details: bodyObj.details } : {}),
        },
      }
    }
    return {
      ok: true,
      httpStatus: reservation.httpStatus,
      requestId: reservation.executionId,
      replayed: true,
      data: reservation.body,
    }
  }

  // 6. Escalate to human approval queue when required by policy OR when atomic quota check rejected direct execution.
  if (
    req.principal.kind === 'admin_agent' &&
    (decision.decision === 'require_approval' || reservation.outcome === 'quota_exceeded')
  ) {
    try {
      const approval = await enqueueApproval({
        db,
        env: req.env,
        origin: req.origin,
        executionId: reservation.executionId,
        principal: req.principal,
        agentName: req.agentName,
        operationId: spec.id,
        targetId,
        risk: decision.decision === 'require_approval' ? decision.risk : 'high',
        reason:
          reservation.outcome === 'quota_exceeded'
            ? reservation.reason
            : decision.decision === 'require_approval'
              ? decision.reason
              : 'Requires human approval.',
        parsedInput,
        canonicalInputJson,
        inputHash: reservation.inputHash,
        nowEpoch,
        waitUntil: req.waitUntil,
        fetchImpl: req.fetchImpl,
        opsNotifier: req.opsNotifier,
      })
      return {
        ok: true,
        httpStatus: 202,
        requestId: reservation.executionId,
        replayed: false,
        approval,
      }
    } catch (error) {
      if (error instanceof AdminOperationError && error.status >= 400 && error.status < 500) {
        await finalizeWriteExecution({
          db,
          executionId: reservation.executionId,
          status: 'failed',
          httpStatus: error.status,
          responseBody: {
            error: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {}),
          },
          nowEpoch,
          auditRecord: null,
        })
        throw error
      }
      await markExecutionUnknown(db, reservation.executionId, nowEpoch)
      throw new AdminOperationError(
        'approval_enqueue_unknown',
        'Approval queue write failed with an indeterminate outcome; inspect execution status before retrying with a new Idempotency-Key.',
        503,
        { requestId: reservation.executionId },
      )
    }
  }

  // 7. Execute strongly typed domain handler directly (zero fake Request reconstruction).
  let domainAuditId: string | null = null
  const execInput =
    spec.id === 'users.credits.adjust' &&
    parsedInput &&
    typeof parsedInput === 'object' &&
    !Array.isArray(parsedInput) &&
    !(parsedInput as Record<string, unknown>).requestId
      ? { ...(parsedInput as Record<string, unknown>), requestId: reservation.executionId }
      : parsedInput

  const ctx: AdminExecutionContext = {
    requestId: reservation.executionId,
    principal: req.principal,
    channel: req.channel,
    env: req.env,
    db,
    waitlistDb,
    mediaDb,
    environment,
    origin: req.origin,
    nowEpoch,
    waitUntil: req.waitUntil,
    request: req.request,
    fetch: req.fetchImpl ?? fetch,
    markAuditWritten(auditId: string) {
      domainAuditId = auditId
    },
  }

  try {
    const { output, auditMeta } = await spec.parseAndRun(execInput, ctx)
    const responsePayload = output ?? { ok: true }
    if (!domainAuditId && output && typeof output === 'object' && 'auditId' in output) {
      const candidate = (output as { auditId?: unknown }).auditId
      if (typeof candidate === 'string' && candidate) domainAuditId = candidate
    }

    const shouldAppendAudit = req.principal.kind === 'admin_agent' || !domainAuditId
    await finalizeWriteExecution({
      db,
      executionId: reservation.executionId,
      status: 'completed',
      httpStatus: 200,
      responseBody: responsePayload,
      nowEpoch,
      auditRecord: shouldAppendAudit
        ? {
            actor: req.principal.actorId,
            action: `cp:${spec.id}`,
            targetType: auditMeta?.targetType ?? spec.group,
            targetId: auditMeta?.targetId ?? targetId ?? spec.id,
            detail: {
              requestId: reservation.executionId,
              operationId: spec.id,
              channel: req.channel,
              ...(req.principal.kind === 'admin_agent'
                ? { agentId: req.principal.agentId, keyId: req.principal.keyId }
                : {}),
              ...(domainAuditId ? { domainAuditId } : {}),
              ...(auditMeta?.detail ?? {}),
            },
          }
        : null,
    })

    return {
      ok: true,
      httpStatus: 200,
      requestId: reservation.executionId,
      replayed: false,
      data: responsePayload,
    }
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
      const details = error instanceof AdminOperationError ? error.details : undefined
      const safeBody = { error: code, message, ...(details ? { details } : {}) }

      await finalizeWriteExecution({
        db,
        executionId: reservation.executionId,
        status: 'failed',
        httpStatus: expectedStatus,
        responseBody: safeBody,
        nowEpoch,
        auditRecord: {
          actor: req.principal.actorId,
          action: `cp_failed:${spec.id}`,
          targetType: spec.group,
          targetId: targetId ?? spec.id,
          detail: {
            requestId: reservation.executionId,
            operationId: spec.id,
            channel: req.channel,
            error: code,
            ...(req.principal.kind === 'admin_agent'
              ? { agentId: req.principal.agentId, keyId: req.principal.keyId }
              : {}),
          },
        },
      })

      return {
        ok: false,
        httpStatus: expectedStatus,
        requestId: reservation.executionId,
        replayed: false,
        error: { code, message, ...(details ? { details } : {}) },
      }
    }

    // Unexpected exception: mark execution `unknown` permanently to prevent blind duplicate retries.
    await markExecutionUnknown(db, reservation.executionId, nowEpoch)
    throw new AdminOperationError(
      'execution_outcome_unknown',
      'Write execution ended with an unknown outcome. Inspect the target resource before retrying with a new Idempotency-Key.',
      500,
      { requestId: reservation.executionId },
    )
  }
}

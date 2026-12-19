import type { RateLimitEnv } from '../../rate-limit.ts'
import { resolveAdminPrincipal, verifyAdminConfirmToken, type AdminEnv } from '../auth.ts'
import { approveAndExecuteApproval, listApprovals, rejectApproval, type ApprovalStatus } from './approvals.ts'
import {
  ADMIN_RATE_LIMIT_BUCKETS,
  assertBoundEnvironment,
  enforceAdminRateLimit,
  isHumanOwnerControlPlaneEnabled,
} from './auth.ts'
import { assertWithinCeiling, matchPermission, validateAgentCapabilities } from './ceiling.ts'
import {
  AdminOperationError,
  type AdminAgentPolicy,
  type AdminControlPlaneEnv,
  type AdminDatabase,
  type AdminPrincipal,
} from './contracts.ts'
import { generateAdminAgentKey } from './crypto.ts'
import { ADMIN_PRIVATE_HEADERS } from './http-adapter.ts'
import {
  AGENT_CAPABILITY_TEMPLATES,
  DEFAULT_ADMIN_AGENT_POLICY,
  KNOWN_AGENT_CAPABILITIES,
  normalizeAdminAgentPolicy,
  parseStoredAgentCapabilities,
  parseStoredAgentPolicy,
  resolveAgentCapabilityWhitelist,
} from './policy.ts'
import type { AdminOperationRegistry } from './registry.ts'

export interface AdminAgentSummary {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly capabilities: readonly string[]
  readonly policy: AdminAgentPolicy
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly disabledAt: number | null
  readonly disabledBy: string | null
  readonly disableReason: string | null
  readonly activeKeyCount: number
  readonly pendingApprovalCount: number
  readonly lastUsedAt: number | null
}

export interface AdminAgentKeyView {
  readonly id: string
  readonly agentId: string
  readonly label: string
  readonly keyPrefix: string
  readonly createdBy: string
  readonly createdAt: number
  readonly expiresAt: number | null
  readonly lastUsedAt: number | null
  readonly revokedAt: number | null
  readonly revokedBy: string | null
}

export interface VerifiedHumanControlContext {
  readonly principal: Exclude<AdminPrincipal, { kind: 'admin_agent' }>
  readonly db: AdminDatabase
  readonly environment: 'test' | 'live'
  readonly origin: string
  readonly secret: string
}

function ownerJson(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(body, {
    status,
    headers: {
      ...ADMIN_PRIVATE_HEADERS,
      ...(extraHeaders ?? {}),
    },
  })
}

function assertSameOriginBrowser(request: Request, url: URL, write: boolean): void {
  const origin = request.headers.get('Origin')
  if (write) {
    if (origin !== url.origin) {
      throw new AdminOperationError('forbidden', 'Same-origin Origin header is required.', 403)
    }
  } else if (origin && origin !== url.origin) {
    throw new AdminOperationError('forbidden', 'Cross-origin access is forbidden.', 403)
  }
  const secFetchSite = request.headers.get('Sec-Fetch-Site')
  if (secFetchSite && secFetchSite !== 'same-origin') {
    throw new AdminOperationError('forbidden', 'Cross-site request rejected.', 403)
  }
}

/**
 * Human browser-only gate for `/api/owner/agents/*` and `/api/owner/approvals/*`:
 * - Strictly rejects any `Authorization` header (Agents can NEVER manage credentials or approve proposals).
 * - Requires single-slot `bindEnvironment()`, human owner/admin session, Same-Origin + `Sec-Fetch-Site`,
 *   valid rolling HMAC `X-Owner-Confirm-Token` on writes, and D1 rate limiting.
 */
export async function requireHumanOwnerControlPlane(options: {
  readonly request: Request
  readonly env: AdminControlPlaneEnv & AdminEnv & RateLimitEnv
  readonly accounts?: unknown
  readonly write: boolean
  readonly requiredCapability: 'admin.agents.manage' | 'admin.approvals.decide'
  readonly nowEpoch: number
  readonly fetchImpl?: typeof fetch
}): Promise<VerifiedHumanControlContext> {
  const { request, env, accounts, write, requiredCapability, nowEpoch, fetchImpl } = options
  const url = new URL(request.url)

  // Hard rule: never accept Bearer / Authorization credentials on the human credential control plane.
  if (request.headers.has('Authorization')) {
    throw new AdminOperationError(
      'human_browser_only',
      'Credential management and approval endpoints are restricted to human browser sessions.',
      403,
    )
  }

  if (!isHumanOwnerControlPlaneEnabled(env)) {
    throw new AdminOperationError('agent_control_plane_disabled', 'Admin Agent control plane is not enabled.', 404)
  }

  assertSameOriginBrowser(request, url, write)

  const bound = await assertBoundEnvironment(request, env)
  const principal = await resolveAdminPrincipal(request, env, accounts, fetchImpl ?? fetch)
  if (!principal || principal.kind === 'admin_agent') {
    throw new AdminOperationError('forbidden', 'Authenticated human administrator session required.', 403)
  }
  if (!matchPermission(requiredCapability, principal.capabilities)) {
    throw new AdminOperationError('forbidden', `Missing required capability '${requiredCapability}'.`, 403)
  }

  if (write) {
    const providedToken = request.headers.get('X-Owner-Confirm-Token')
    const valid = await verifyAdminConfirmToken(env, principal.actorId, providedToken, nowEpoch)
    if (!valid) {
      throw new AdminOperationError(
        'confirm_token_required',
        'Valid X-Owner-Confirm-Token header is required for control plane writes.',
        403,
      )
    }
    await enforceAdminRateLimit({
      db: bound.db,
      env,
      request,
      bucket: ADMIN_RATE_LIMIT_BUCKETS.ownerControl,
      subject: principal.actorId,
      nowEpoch,
    })
  }

  return {
    principal,
    db: bound.db,
    environment: bound.environment,
    origin: bound.origin,
    secret: bound.secret,
  }
}

function cleanAgentName(raw: unknown): string {
  if (typeof raw !== 'string') throw new AdminOperationError('invalid_name', 'Agent name is required.', 400)
  const trimmed = raw.trim()
  if (trimmed.length < 2 || trimmed.length > 80 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new AdminOperationError('invalid_name', 'Agent name must be 2..80 printable characters.', 400)
  }
  return trimmed
}

function cleanDescription(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') throw new AdminOperationError('invalid_description', 'Description must be a string.', 400)
  const trimmed = raw.trim()
  if (trimmed.length > 300 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new AdminOperationError('invalid_description', 'Description must be <= 300 printable characters.', 400)
  }
  return trimmed
}

function cleanReason(raw: unknown, fallback?: string): string {
  if ((raw === undefined || raw === null || raw === '') && fallback) return fallback
  if (typeof raw !== 'string') throw new AdminOperationError('invalid_reason', 'Audit reason must be a string.', 400)
  const trimmed = raw.trim()
  if (trimmed.length < 2 || trimmed.length > 200 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new AdminOperationError('invalid_reason', 'Audit reason must be 2..200 printable characters.', 400)
  }
  return trimmed
}

interface RawAgentRow {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly capabilitiesJson: string
  readonly policyJson: string
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly disabledAt: number | null
  readonly disabledBy: string | null
  readonly disableReason: string | null
  readonly activeKeyCount: number
  readonly pendingApprovalCount: number
  readonly lastUsedAt: number | null
}

function hydrateAgentSummary(row: RawAgentRow): AdminAgentSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    capabilities: [...parseStoredAgentCapabilities(row.capabilitiesJson)],
    policy: parseStoredAgentPolicy(row.policyJson),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    disabledAt: row.disabledAt,
    disabledBy: row.disabledBy,
    disableReason: row.disableReason,
    activeKeyCount: Number(row.activeKeyCount ?? 0),
    pendingApprovalCount: Number(row.pendingApprovalCount ?? 0),
    lastUsedAt: row.lastUsedAt ?? null,
  }
}

export async function listAdminAgents(
  db: AdminDatabase,
  nowEpoch = Math.floor(Date.now() / 1000),
  knownWhitelist?: ReadonlySet<string>,
): Promise<{
  readonly items: readonly AdminAgentSummary[]
  readonly knownCapabilities: readonly string[]
  readonly templates: typeof AGENT_CAPABILITY_TEMPLATES
  readonly defaultPolicy: AdminAgentPolicy
}> {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.name, a.description, a.capabilities_json AS capabilitiesJson,
              a.policy_json AS policyJson, a.created_by AS createdBy, a.created_at AS createdAt,
              a.updated_at AS updatedAt, a.disabled_at AS disabledAt, a.disabled_by AS disabledBy,
              a.disable_reason AS disableReason,
              (SELECT COUNT(*) FROM starter_admin_agent_keys k
                WHERE k.agent_id = a.id AND k.revoked_at IS NULL
                  AND (k.expires_at IS NULL OR k.expires_at > ?)) AS activeKeyCount,
              (SELECT COUNT(*) FROM starter_admin_approvals ap
                WHERE ap.agent_id = a.id AND ap.status = 'pending' AND ap.expires_at > ?) AS pendingApprovalCount,
              (SELECT MAX(k.last_used_at) FROM starter_admin_agent_keys k
                WHERE k.agent_id = a.id) AS lastUsedAt
         FROM starter_admin_agents a
        ORDER BY a.disabled_at IS NOT NULL ASC, a.created_at DESC, a.id DESC`,
    )
    .bind(nowEpoch, nowEpoch)
    .all<RawAgentRow>()

  return {
    items: results.map(hydrateAgentSummary),
    knownCapabilities: [...(knownWhitelist ?? KNOWN_AGENT_CAPABILITIES)].sort(),
    templates: AGENT_CAPABILITY_TEMPLATES,
    defaultPolicy: DEFAULT_ADMIN_AGENT_POLICY,
  }
}

async function getAgentOrThrow(db: AdminDatabase, agentId: string, nowEpoch: number): Promise<AdminAgentSummary> {
  const row = await db
    .prepare(
      `SELECT a.id, a.name, a.description, a.capabilities_json AS capabilitiesJson,
              a.policy_json AS policyJson, a.created_by AS createdBy, a.created_at AS createdAt,
              a.updated_at AS updatedAt, a.disabled_at AS disabledAt, a.disabled_by AS disabledBy,
              a.disable_reason AS disableReason,
              (SELECT COUNT(*) FROM starter_admin_agent_keys k
                WHERE k.agent_id = a.id AND k.revoked_at IS NULL
                  AND (k.expires_at IS NULL OR k.expires_at > ?)) AS activeKeyCount,
              (SELECT COUNT(*) FROM starter_admin_approvals ap
                WHERE ap.agent_id = a.id AND ap.status = 'pending' AND ap.expires_at > ?) AS pendingApprovalCount,
              (SELECT MAX(k.last_used_at) FROM starter_admin_agent_keys k
                WHERE k.agent_id = a.id) AS lastUsedAt
         FROM starter_admin_agents a
        WHERE a.id = ?
        LIMIT 1`,
    )
    .bind(nowEpoch, nowEpoch, agentId)
    .first<RawAgentRow>()
  if (!row) {
    throw new AdminOperationError('not_found', 'Admin Agent not found.', 404)
  }
  return hydrateAgentSummary(row)
}

export async function createAdminAgent(
  db: AdminDatabase,
  actor: Exclude<AdminPrincipal, { kind: 'admin_agent' }>,
  input: {
    readonly name: unknown
    readonly description?: unknown
    readonly capabilities: unknown
    readonly policy?: unknown
  },
  nowEpoch = Math.floor(Date.now() / 1000),
  knownWhitelist: ReadonlySet<string> = KNOWN_AGENT_CAPABILITIES,
): Promise<{ readonly ok: true; readonly agent: AdminAgentSummary; readonly auditId: string }> {
  const name = cleanAgentName(input.name)
  const description = cleanDescription(input.description)
  if (!Array.isArray(input.capabilities) || input.capabilities.length === 0) {
    throw new AdminOperationError('invalid_capabilities', 'At least one explicit capability is required.', 400)
  }
  const capabilities = validateAgentCapabilities(
    input.capabilities.map(item => (typeof item === 'string' ? item : '')),
    knownWhitelist,
  )
  if (capabilities.length === 0) {
    throw new AdminOperationError('invalid_capabilities', 'At least one valid capability is required.', 400)
  }
  assertWithinCeiling(actor, capabilities, 'Cannot grant capabilities above your own permission ceiling.')
  const policy = normalizeAdminAgentPolicy(input.policy)

  const id = `ag_${crypto.randomUUID().replaceAll('-', '')}`
  const auditId = crypto.randomUUID()
  await db.batch([
    db
      .prepare(
        `INSERT INTO starter_admin_agents(
           id, name, description, capabilities_json, policy_json,
           created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        name,
        description,
        JSON.stringify(capabilities),
        JSON.stringify(policy),
        actor.actorId,
        nowEpoch,
        nowEpoch,
      ),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'admin_agent_create', 'admin_agent', ?, ?, ?)`,
      )
      .bind(auditId, actor.actorId, id, JSON.stringify({ name, capabilities, policy }), nowEpoch),
  ])

  return { ok: true, agent: await getAgentOrThrow(db, id, nowEpoch), auditId }
}

export async function updateAdminAgent(
  db: AdminDatabase,
  actor: Exclude<AdminPrincipal, { kind: 'admin_agent' }>,
  agentId: string,
  input: {
    readonly name?: unknown
    readonly description?: unknown
    readonly capabilities?: unknown
    readonly policy?: unknown
  },
  nowEpoch = Math.floor(Date.now() / 1000),
  knownWhitelist: ReadonlySet<string> = KNOWN_AGENT_CAPABILITIES,
  registry?: AdminOperationRegistry,
): Promise<{ readonly ok: true; readonly agent: AdminAgentSummary; readonly auditId: string }> {
  const existing = await getAgentOrThrow(db, agentId, nowEpoch)
  const nextName = input.name !== undefined ? cleanAgentName(input.name) : existing.name
  const nextDesc = input.description !== undefined ? cleanDescription(input.description) : existing.description

  let nextCaps = [...existing.capabilities]
  if (input.capabilities !== undefined) {
    if (!Array.isArray(input.capabilities) || input.capabilities.length === 0) {
      throw new AdminOperationError('invalid_capabilities', 'Capabilities must be a non-empty array.', 400)
    }
    nextCaps = validateAgentCapabilities(
      input.capabilities.map(item => (typeof item === 'string' ? item : '')),
      knownWhitelist,
    )
    if (nextCaps.length === 0) {
      throw new AdminOperationError('invalid_capabilities', 'At least one valid capability is required.', 400)
    }
  }

  // Ceiling check covers BOTH existing and next capabilities (prevents privilege takeover of higher-scope agents).
  assertWithinCeiling(
    actor,
    [...existing.capabilities, ...nextCaps],
    'Cannot modify an Agent whose capabilities exceed your permission ceiling.',
  )

  const nextPolicy =
    input.policy !== undefined ? normalizeAdminAgentPolicy(input.policy, existing.policy) : existing.policy
  const auditId = crypto.randomUUID()

  const nextCapSet = new Set(nextCaps)
  const enabledReadOnly = !existing.policy.readOnlyMode && nextPolicy.readOnlyMode === true
  const removedCaps = existing.capabilities.filter(cap => !nextCapSet.has(cap))
  const policyChangedPayload = JSON.stringify({
    error: 'agent_policy_changed',
    reason: enabledReadOnly ? 'read_only_mode_enabled' : 'capability_removed',
  })

  const statements = [
    db
      .prepare(
        `UPDATE starter_admin_agents
            SET name = ?, description = ?, capabilities_json = ?, policy_json = ?, updated_at = ?
          WHERE id = ?`,
      )
      .bind(nextName, nextDesc, JSON.stringify(nextCaps), JSON.stringify(nextPolicy), nowEpoch, agentId),
  ]

  if (enabledReadOnly) {
    statements.push(
      db
        .prepare(
          `UPDATE starter_admin_approvals
              SET status = 'rejected', decided_by = ?, decision_note = 'agent_policy_changed', decided_at = ?
            WHERE agent_id = ? AND status = 'pending'`,
        )
        .bind(actor.actorId, nowEpoch, agentId),
      db
        .prepare(
          `UPDATE starter_admin_executions
              SET status = 'failed', http_status = 409, response_json = ?, completed_at = ?
            WHERE agent_id = ? AND status = 'awaiting_approval'`,
        )
        .bind(policyChangedPayload, nowEpoch, agentId),
    )
  } else if (removedCaps.length > 0) {
    const pendingRes = await db
      .prepare(
        `SELECT id, execution_id AS executionId, operation_id AS operationId
           FROM starter_admin_approvals
          WHERE agent_id = ? AND status = 'pending'`,
      )
      .bind(agentId)
      .all<{ id: string; executionId: string; operationId: string }>()
    const affected = pendingRes.results.filter(row => {
      if (!registry) return true
      const spec = registry.get(row.operationId)
      return !spec || !nextCapSet.has(spec.capability)
    })
    for (const row of affected) {
      statements.push(
        db
          .prepare(
            `UPDATE starter_admin_approvals
                SET status = 'rejected', decided_by = ?, decision_note = 'agent_policy_changed', decided_at = ?
              WHERE id = ? AND status = 'pending'`,
          )
          .bind(actor.actorId, nowEpoch, row.id),
        db
          .prepare(
            `UPDATE starter_admin_executions
                SET status = 'failed', http_status = 409, response_json = ?, completed_at = ?
              WHERE id = ? AND status = 'awaiting_approval'`,
          )
          .bind(policyChangedPayload, nowEpoch, row.executionId),
      )
    }
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'admin_agent_update', 'admin_agent', ?, ?, ?)`,
      )
      .bind(
        auditId,
        actor.actorId,
        agentId,
        JSON.stringify({ name: nextName, capabilities: nextCaps, policy: nextPolicy }),
        nowEpoch,
      ),
  )

  await db.batch(statements)

  return { ok: true, agent: await getAgentOrThrow(db, agentId, nowEpoch), auditId }
}

/**
 * Soft-disables an Admin Agent atomically:
 * - Sets `disabled_at` (never hard-deletes).
 * - Immediately revokes all active API keys belonging to the Agent.
 * - Rejects all pending approvals originated by the Agent.
 * - Appends an immutable audit entry.
 */
export async function disableAdminAgent(
  db: AdminDatabase,
  actor: Exclude<AdminPrincipal, { kind: 'admin_agent' }>,
  agentId: string,
  reasonInput: unknown,
  nowEpoch = Math.floor(Date.now() / 1000),
): Promise<{ readonly ok: true; readonly agent: AdminAgentSummary; readonly auditId: string }> {
  const existing = await getAgentOrThrow(db, agentId, nowEpoch)
  assertWithinCeiling(actor, existing.capabilities, 'Cannot disable an Agent above your permission ceiling.')
  const reason = cleanReason(reasonInput, 'Disabled by administrator')
  const auditId = crypto.randomUUID()

  const disabledExecutionPayload = JSON.stringify({ error: 'agent_disabled', reason })
  await db.batch([
    db
      .prepare(
        `UPDATE starter_admin_agents
            SET disabled_at = ?, disabled_by = ?, disable_reason = ?, updated_at = ?
          WHERE id = ?`,
      )
      .bind(nowEpoch, actor.actorId, reason, nowEpoch, agentId),
    db
      .prepare(
        `UPDATE starter_admin_agent_keys
            SET revoked_at = ?, revoked_by = ?
          WHERE agent_id = ? AND revoked_at IS NULL`,
      )
      .bind(nowEpoch, actor.actorId, agentId),
    db
      .prepare(
        `UPDATE starter_admin_approvals
            SET status = 'rejected', decided_by = ?, decision_note = 'agent_disabled', decided_at = ?
          WHERE agent_id = ? AND status = 'pending'`,
      )
      .bind(actor.actorId, nowEpoch, agentId),
    db
      .prepare(
        `UPDATE starter_admin_executions
            SET status = 'failed', http_status = 403, response_json = ?, completed_at = ?
          WHERE agent_id = ? AND status = 'awaiting_approval'`,
      )
      .bind(disabledExecutionPayload, nowEpoch, agentId),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'admin_agent_disable', 'admin_agent', ?, ?, ?)`,
      )
      .bind(auditId, actor.actorId, agentId, JSON.stringify({ name: existing.name, reason }), nowEpoch),
  ])

  return { ok: true, agent: await getAgentOrThrow(db, agentId, nowEpoch), auditId }
}

export async function enableAdminAgent(
  db: AdminDatabase,
  actor: Exclude<AdminPrincipal, { kind: 'admin_agent' }>,
  agentId: string,
  reasonInput: unknown,
  nowEpoch = Math.floor(Date.now() / 1000),
): Promise<{ readonly ok: true; readonly agent: AdminAgentSummary; readonly auditId: string }> {
  const existing = await getAgentOrThrow(db, agentId, nowEpoch)
  assertWithinCeiling(actor, existing.capabilities, 'Cannot re-enable an Agent above your permission ceiling.')
  const reason = cleanReason(reasonInput, 'Re-enabled by administrator')
  const auditId = crypto.randomUUID()

  await db.batch([
    db
      .prepare(
        `UPDATE starter_admin_agents
            SET disabled_at = NULL, disabled_by = NULL, disable_reason = NULL, updated_at = ?
          WHERE id = ?`,
      )
      .bind(nowEpoch, agentId),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'admin_agent_enable', 'admin_agent', ?, ?, ?)`,
      )
      .bind(auditId, actor.actorId, agentId, JSON.stringify({ name: existing.name, reason }), nowEpoch),
  ])

  return { ok: true, agent: await getAgentOrThrow(db, agentId, nowEpoch), auditId }
}

export async function listAgentKeys(
  db: AdminDatabase,
  agentId: string,
  nowEpoch = Math.floor(Date.now() / 1000),
): Promise<{ readonly items: readonly AdminAgentKeyView[] }> {
  await getAgentOrThrow(db, agentId, nowEpoch)
  const { results } = await db
    .prepare(
      `SELECT id, agent_id AS agentId, label, key_prefix AS keyPrefix,
              created_by AS createdBy, created_at AS createdAt,
              expires_at AS expiresAt, last_used_at AS lastUsedAt,
              revoked_at AS revokedAt, revoked_by AS revokedBy
         FROM starter_admin_agent_keys
        WHERE agent_id = ?
        ORDER BY revoked_at IS NOT NULL ASC, created_at DESC, id DESC`,
    )
    .bind(agentId)
    .all<AdminAgentKeyView>()
  return { items: results }
}

export async function issueAgentKey(
  db: AdminDatabase,
  actor: Exclude<AdminPrincipal, { kind: 'admin_agent' }>,
  agentId: string,
  input: { readonly label: unknown; readonly expiresInDays?: unknown },
  nowEpoch = Math.floor(Date.now() / 1000),
): Promise<{
  readonly ok: true
  readonly key: AdminAgentKeyView
  readonly rawKey: string
  readonly auditId: string
}> {
  const existing = await getAgentOrThrow(db, agentId, nowEpoch)
  if (existing.disabledAt !== null) {
    throw new AdminOperationError('agent_disabled', 'Cannot issue a key for a disabled Admin Agent.', 409)
  }
  assertWithinCeiling(actor, existing.capabilities, 'Cannot issue keys for an Agent above your permission ceiling.')

  if (typeof input.label !== 'string') {
    throw new AdminOperationError('invalid_label', 'Key label is required.', 400)
  }
  const label = input.label.trim()
  if (label.length < 1 || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) {
    throw new AdminOperationError('invalid_label', 'Key label must be 1..80 printable characters.', 400)
  }

  let expiresAt: number | null = null
  if (input.expiresInDays !== undefined && input.expiresInDays !== null && input.expiresInDays !== 0) {
    if (
      typeof input.expiresInDays !== 'number' ||
      !Number.isSafeInteger(input.expiresInDays) ||
      input.expiresInDays < 1 ||
      input.expiresInDays > 365
    ) {
      throw new AdminOperationError('invalid_expiry', 'expiresInDays must be null or an integer between 1 and 365.', 400)
    }
    expiresAt = nowEpoch + input.expiresInDays * 86_400
  }

  const { rawKey, keyHash, keyPrefix } = await generateAdminAgentKey()
  const keyId = `agk_${crypto.randomUUID().replaceAll('-', '')}`
  const auditId = crypto.randomUUID()

  await db.batch([
    db
      .prepare(
        `INSERT INTO starter_admin_agent_keys(
           id, agent_id, label, key_hash, key_prefix, created_by, created_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(keyId, agentId, label, keyHash, keyPrefix, actor.actorId, nowEpoch, expiresAt),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'admin_agent_key_issue', 'admin_agent_key', ?, ?, ?)`,
      )
      .bind(
        auditId,
        actor.actorId,
        keyId,
        JSON.stringify({ agentId, label, keyPrefix, expiresAt }),
        nowEpoch,
      ),
  ])

  return {
    ok: true,
    rawKey,
    auditId,
    key: {
      id: keyId,
      agentId,
      label,
      keyPrefix,
      createdBy: actor.actorId,
      createdAt: nowEpoch,
      expiresAt,
      lastUsedAt: null,
      revokedAt: null,
      revokedBy: null,
    },
  }
}

export async function revokeAgentKey(
  db: AdminDatabase,
  actor: Exclude<AdminPrincipal, { kind: 'admin_agent' }>,
  agentId: string,
  keyId: string,
  reasonInput: unknown,
  nowEpoch = Math.floor(Date.now() / 1000),
): Promise<{ readonly ok: true; readonly keyId: string; readonly auditId: string | null }> {
  const existing = await getAgentOrThrow(db, agentId, nowEpoch)
  assertWithinCeiling(actor, existing.capabilities, 'Cannot revoke keys for an Agent above your permission ceiling.')
  const reason = cleanReason(reasonInput, 'Revoked by administrator')

  const keyRow = await db
    .prepare('SELECT id, key_prefix AS keyPrefix, revoked_at AS revokedAt FROM starter_admin_agent_keys WHERE id = ? AND agent_id = ? LIMIT 1')
    .bind(keyId, agentId)
    .first<{ id: string; keyPrefix: string; revokedAt: number | null }>()
  if (!keyRow) {
    throw new AdminOperationError('not_found', 'Agent key not found.', 404)
  }

  const auditId = keyRow.revokedAt === null ? crypto.randomUUID() : null
  if (keyRow.revokedAt === null && auditId) {
    await db.batch([
      db
        .prepare('UPDATE starter_admin_agent_keys SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL')
        .bind(nowEpoch, actor.actorId, keyId),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'admin_agent_key_revoke', 'admin_agent_key', ?, ?, ?)`,
        )
        .bind(auditId, actor.actorId, keyId, JSON.stringify({ agentId, keyPrefix: keyRow.keyPrefix, reason }), nowEpoch),
    ])
  }
  return { ok: true, keyId, auditId }
}

async function readOwnerJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? ''
  if (!contentType.startsWith('application/json')) {
    throw new AdminOperationError('invalid_content_type', 'Content-Type must be application/json.', 400)
  }
  const reader = request.body?.getReader()
  if (!reader) return {}
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        text += decoder.decode()
        break
      }
      bytes += value.byteLength
      if (bytes > 64 * 1024) {
        await reader.cancel()
        throw new AdminOperationError('body_too_large', 'Request body too large.', 413)
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
  if (!text.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new AdminOperationError('invalid_json', 'Body must be valid JSON.', 400)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AdminOperationError('invalid_json', 'Body must be a JSON object.', 400)
  }
  return parsed as Record<string, unknown>
}

export async function handleHumanOwnerControlPlaneRequest(options: {
  readonly request: Request
  readonly env: AdminControlPlaneEnv & AdminEnv & RateLimitEnv
  readonly registry: AdminOperationRegistry
  readonly accounts?: unknown
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly fetchImpl?: typeof fetch
  readonly nowEpoch?: number
}): Promise<Response> {
  const { request, env, registry, accounts, waitUntil, fetchImpl } = options
  const nowEpoch = options.nowEpoch ?? Math.floor(Date.now() / 1000)
  const url = new URL(request.url)
  const path = url.pathname
  const method = request.method.toUpperCase()

  try {
    // 1. Human-only Approval Queue endpoints: /api/owner/approvals*
    if (path === '/api/owner/approvals' || path.startsWith('/api/owner/approvals/')) {
      const isWrite = method !== 'GET'
      const ctx = await requireHumanOwnerControlPlane({
        request,
        env,
        accounts,
        write: isWrite,
        requiredCapability: 'admin.approvals.decide',
        nowEpoch,
        fetchImpl,
      })

      if (path === '/api/owner/approvals' && method === 'GET') {
        const statusParam = url.searchParams.get('status') ?? 'all'
        const allowedStatuses = new Set(['all', 'pending', 'approved', 'rejected', 'executed', 'failed', 'unknown', 'expired'])
        const status = allowedStatuses.has(statusParam) ? (statusParam as ApprovalStatus | 'all') : 'all'
        const page = Number(url.searchParams.get('page') ?? '1')
        const pageSize = Number(url.searchParams.get('pageSize') ?? '25')
        const agentId = url.searchParams.get('agentId') ?? undefined
        return ownerJson(
          await listApprovals(ctx.db, {
            status,
            agentId,
            page: Number.isSafeInteger(page) ? page : 1,
            pageSize: Number.isSafeInteger(pageSize) ? pageSize : 25,
            nowEpoch,
          }),
        )
      }

      const approveMatch = /^\/api\/owner\/approvals\/([A-Za-z0-9_-]{4,96})\/(approve|reject)$/.exec(path)
      if (approveMatch && method === 'POST') {
        const [, approvalId, action] = approveMatch
        const body = await readOwnerJsonBody(request)
        if (action === 'approve') {
          const outcome = await approveAndExecuteApproval({
            db: ctx.db,
            env,
            secret: ctx.secret,
            origin: ctx.origin,
            environment: ctx.environment,
            registry,
            approver: ctx.principal,
            approvalId: approvalId!,
            note: typeof body.note === 'string' ? body.note : undefined,
            nowEpoch,
            waitUntil,
            fetchImpl,
          })
          return ownerJson(outcome, outcome.ok ? 200 : 422)
        }
        return ownerJson(
          await rejectApproval({
            db: ctx.db,
            approver: ctx.principal,
            approvalId: approvalId!,
            note: typeof body.note === 'string' ? body.note : '',
            nowEpoch,
          }),
        )
      }

      return ownerJson({ error: 'not_found' }, 404)
    }

    // 2. Human-only Admin Agent & Key Control Plane: /api/owner/agents*
    if (path === '/api/owner/agents' || path.startsWith('/api/owner/agents/')) {
      const isWrite = method !== 'GET'
      const knownWhitelist = resolveAgentCapabilityWhitelist(registry)
      const ctx = await requireHumanOwnerControlPlane({
        request,
        env,
        accounts,
        write: isWrite,
        requiredCapability: 'admin.agents.manage',
        nowEpoch,
        fetchImpl,
      })
      if (method === 'DELETE') {
        return ownerJson(
          { error: 'hard_delete_forbidden', message: 'Admin Agents cannot be hard-deleted; use soft disable instead.' },
          405,
          { Allow: 'GET, POST, PATCH' },
        )
      }

      if (path === '/api/owner/agents' && method === 'GET') {
        return ownerJson(await listAdminAgents(ctx.db, nowEpoch, knownWhitelist))
      }
      if (path === '/api/owner/agents' && method === 'POST') {
        const body = await readOwnerJsonBody(request)
        return ownerJson(
          await createAdminAgent(
            ctx.db,
            ctx.principal,
            {
              name: body.name,
              description: body.description,
              capabilities: body.capabilities,
              policy: body.policy,
            },
            nowEpoch,
            knownWhitelist,
          ),
          201,
        )
      }

      const agentMatch = /^\/api\/owner\/agents\/([A-Za-z0-9_-]{4,96})$/.exec(path)
      if (agentMatch) {
        const agentId = agentMatch[1]!
        if (method === 'GET') {
          const [agent, keys] = await Promise.all([
            getAgentOrThrow(ctx.db, agentId, nowEpoch),
            listAgentKeys(ctx.db, agentId, nowEpoch),
          ])
          return ownerJson({ agent, keys: keys.items })
        }
        if (method === 'PATCH') {
          const body = await readOwnerJsonBody(request)
          return ownerJson(
            await updateAdminAgent(
              ctx.db,
              ctx.principal,
              agentId,
              {
                name: body.name,
                description: body.description,
                capabilities: body.capabilities,
                policy: body.policy,
              },
              nowEpoch,
              knownWhitelist,
              registry,
            ),
          )
        }
        return ownerJson({ error: 'method_not_allowed' }, 405, { Allow: 'GET, PATCH' })
      }

      const toggleMatch = /^\/api\/owner\/agents\/([A-Za-z0-9_-]{4,96})\/(disable|enable)$/.exec(path)
      if (toggleMatch && method === 'POST') {
        const [, agentId, action] = toggleMatch
        const body = await readOwnerJsonBody(request)
        if (action === 'disable') {
          return ownerJson(await disableAdminAgent(ctx.db, ctx.principal, agentId!, body.reason, nowEpoch))
        }
        return ownerJson(await enableAdminAgent(ctx.db, ctx.principal, agentId!, body.reason, nowEpoch))
      }

      const keysMatch = /^\/api\/owner\/agents\/([A-Za-z0-9_-]{4,96})\/keys$/.exec(path)
      if (keysMatch) {
        const agentId = keysMatch[1]!
        if (method === 'GET') {
          return ownerJson(await listAgentKeys(ctx.db, agentId, nowEpoch))
        }
        if (method === 'POST') {
          const body = await readOwnerJsonBody(request)
          return ownerJson(
            await issueAgentKey(
              ctx.db,
              ctx.principal,
              agentId,
              { label: body.label, expiresInDays: body.expiresInDays },
              nowEpoch,
            ),
            201,
          )
        }
        return ownerJson({ error: 'method_not_allowed' }, 405, { Allow: 'GET, POST' })
      }

      const revokeMatch = /^\/api\/owner\/agents\/([A-Za-z0-9_-]{4,96})\/keys\/([A-Za-z0-9_-]{4,96})\/revoke$/.exec(path)
      if (revokeMatch && method === 'POST') {
        const [, agentId, keyId] = revokeMatch
        const body = await readOwnerJsonBody(request)
        return ownerJson(await revokeAgentKey(ctx.db, ctx.principal, agentId!, keyId!, body.reason, nowEpoch))
      }

      return ownerJson({ error: 'not_found' }, 404)
    }

    return ownerJson({ error: 'not_found' }, 404)
  } catch (error) {
    if (error instanceof AdminOperationError) {
      const extra: Record<string, string> = {}
      if (error.status === 429 && error.details?.retryAfter) {
        extra['Retry-After'] = String(error.details.retryAfter)
      }
      return ownerJson(
        {
          error: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
        error.status,
        extra,
      )
    }
    return ownerJson({ error: 'internal_error' }, 500)
  }
}

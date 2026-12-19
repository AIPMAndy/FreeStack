import { isProtectedConfigKey } from '../../kernel/runtime-config.ts'
import { patchTouchesSensitiveKeys } from '../settings-test.ts'
import { HUMAN_ONLY_CAPABILITIES, matchPermission, validateAgentCapabilities } from './ceiling.ts'
import {
  AdminOperationError,
  type AdminAgentPolicy,
  type AdminPrincipal,
  type ErasedAdminOperationSpec,
} from './contracts.ts'

/**
 * Complete explicit allowlist of capabilities assignable to Admin Agents.
 * Excludes bare `*`, wildcards, and all `HUMAN_ONLY_CAPABILITIES`.
 */
export const KNOWN_AGENT_CAPABILITIES: ReadonlySet<string> = new Set([
  'admin.analytics.read',
  'admin.users.read',
  'admin.users.ban',
  'admin.credits.read',
  'admin.credits.adjust',
  'admin.plans.grant',
  'admin.rbac.read',
  'admin.orders.read',
  'admin.orders.refund',
  'admin.subscriptions.read',
  'admin.reviews.read',
  'admin.reviews.resolve',
  'admin.redeem.read',
  'admin.redeem.write',
  'admin.redeem.revoke',
  'admin.blog.read',
  'admin.blog.write',
  'admin.waitlist.read',
  'admin.waitlist.export',
  'admin.tickets.read',
  'admin.tickets.write',
  'admin.tickets.reply',
  'admin.media.read',
  'admin.media.write',
  'admin.settings.read',
  'admin.settings.write',
  'admin.settings.test',
  'admin.notify.test',
  'admin.system.read',
  'admin.audit.read',
])

export interface AgentCapabilityTemplate {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly capabilities: readonly string[]
  readonly policy: Partial<AdminAgentPolicy>
}

export const AGENT_CAPABILITY_TEMPLATES: readonly AgentCapabilityTemplate[] = [
  {
    id: 'readonly_cmo',
    name: 'Read-Only Analyst & CMO',
    description: 'Read analytics, ops health, orders, subscriptions, media failures, and audit logs. Ideal for automated CMO loops.',
    capabilities: [
      'admin.analytics.read',
      'admin.users.read',
      'admin.orders.read',
      'admin.subscriptions.read',
      'admin.credits.read',
      'admin.reviews.read',
      'admin.waitlist.read',
      'admin.media.read',
      'admin.system.read',
      'admin.audit.read',
    ],
    policy: {
      maxCreditsPerAdjust: 0,
      maxCreditsPerDay: 0,
      maxBansPerHour: 0,
      readOnlyMode: true,
    },
  },
  {
    id: 'support_content',
    name: 'Support & Content Ops',
    description: 'Read customer 360 context, reply to support tickets, manage blog posts, and retry media jobs within safe limits.',
    capabilities: [
      'admin.analytics.read',
      'admin.users.read',
      'admin.orders.read',
      'admin.subscriptions.read',
      'admin.credits.read',
      'admin.tickets.read',
      'admin.tickets.write',
      'admin.tickets.reply',
      'admin.blog.read',
      'admin.blog.write',
      'admin.waitlist.read',
      'admin.media.read',
      'admin.media.write',
      'admin.audit.read',
    ],
    policy: {
      maxCreditsPerAdjust: 0,
      maxCreditsPerDay: 0,
      maxBansPerHour: 2,
      readOnlyMode: false,
    },
  },
  {
    id: 'controlled_finance',
    name: 'Controlled Commerce Ops',
    description: 'Bounded credit adjustments and bans within strict quotas; refunds, plan grants, and review resolutions route to human approval.',
    capabilities: [
      'admin.analytics.read',
      'admin.users.read',
      'admin.users.ban',
      'admin.orders.read',
      'admin.orders.refund',
      'admin.subscriptions.read',
      'admin.credits.read',
      'admin.credits.adjust',
      'admin.plans.grant',
      'admin.reviews.read',
      'admin.reviews.resolve',
      'admin.redeem.read',
      'admin.tickets.read',
      'admin.tickets.reply',
      'admin.media.read',
      'admin.audit.read',
    ],
    policy: {
      maxCreditsPerAdjust: 500,
      maxCreditsPerDay: 2000,
      maxBansPerHour: 5,
      readOnlyMode: false,
    },
  },
]

export const DEFAULT_ADMIN_AGENT_POLICY: AdminAgentPolicy = {
  maxCreditsPerAdjust: 500,
  maxCreditsPerDay: 2000,
  maxBansPerHour: 5,
  readRateLimitPerMin: 120,
  writeRateLimitPerMin: 20,
  requireApprovalFor: [
    'orders.refund',
    'users.plan.grant',
    'reviews.resolve',
    'settings.update',
    'redeem.batches.create',
    'redeem.codes.toggle',
    'redeem.records.revoke',
  ],
  approvalTtlSeconds: 86_400,
  readOnlyMode: false,
}

/**
 * Operations whose risk is governed by structured numeric quotas (`AdminAgentPolicy`)
 * rather than unconditional approval (still routed to approval once quota is exceeded
 * or when explicitly listed in `policy.requireApprovalFor`).
 */
const QUOTA_GOVERNED_OPERATIONS: ReadonlySet<string> = new Set([
  'users.credits.adjust',
  'users.ban',
  'users.unban',
])

const FORBIDDEN_APPROVAL_SECRET_KEY_RE =
  /(?:^|_|-)(?:password|newpassword|secret|apikey|api_key|privatekey|private_key|webhooksecret|webhook_secret|bottoken|bot_token|relaytoken|relay_token|accesstoken|access_token|clientsecret|client_secret|masterkey|master_key)$/i

function clampInt(value: unknown, fallback: number, min: number, max: number, fieldName: string): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new AdminOperationError(
      'invalid_policy',
      `Policy field "${fieldName}" must be an integer between ${min} and ${max}.`,
      400,
    )
  }
  return value
}

export function normalizeAdminAgentPolicy(raw: unknown, base: AdminAgentPolicy = DEFAULT_ADMIN_AGENT_POLICY): AdminAgentPolicy {
  if (raw === undefined || raw === null) return { ...base, requireApprovalFor: [...base.requireApprovalFor] }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AdminOperationError('invalid_policy', 'Agent policy must be an object.', 400)
  }
  const obj = raw as Record<string, unknown>
  const maxCreditsPerAdjust = clampInt(obj.maxCreditsPerAdjust, base.maxCreditsPerAdjust, 0, 100_000, 'maxCreditsPerAdjust')
  const maxCreditsPerDay = clampInt(obj.maxCreditsPerDay, base.maxCreditsPerDay, 0, 500_000, 'maxCreditsPerDay')
  const maxBansPerHour = clampInt(obj.maxBansPerHour, base.maxBansPerHour, 0, 100, 'maxBansPerHour')
  const readRateLimitPerMin = clampInt(obj.readRateLimitPerMin, base.readRateLimitPerMin, 1, 600, 'readRateLimitPerMin')
  const writeRateLimitPerMin = clampInt(obj.writeRateLimitPerMin, base.writeRateLimitPerMin, 1, 120, 'writeRateLimitPerMin')
  const approvalTtlSeconds = clampInt(obj.approvalTtlSeconds, base.approvalTtlSeconds, 300, 604_800, 'approvalTtlSeconds')

  let readOnlyMode = base.readOnlyMode
  if (obj.readOnlyMode !== undefined) {
    if (typeof obj.readOnlyMode !== 'boolean') {
      throw new AdminOperationError('invalid_policy', 'Policy field "readOnlyMode" must be a boolean.', 400)
    }
    readOnlyMode = obj.readOnlyMode
  }

  let requireApprovalFor: string[] = [...base.requireApprovalFor]
  if (obj.requireApprovalFor !== undefined) {
    if (!Array.isArray(obj.requireApprovalFor) || obj.requireApprovalFor.length > 64) {
      throw new AdminOperationError('invalid_policy', 'Policy field "requireApprovalFor" must be a string array.', 400)
    }
    const cleaned: string[] = []
    for (const entry of obj.requireApprovalFor) {
      if (typeof entry !== 'string' || !/^[a-z][a-z0-9._-]{1,80}$/.test(entry.trim())) {
        throw new AdminOperationError('invalid_policy', 'Invalid operation id in requireApprovalFor.', 400)
      }
      const id = entry.trim()
      if (!cleaned.includes(id)) cleaned.push(id)
    }
    requireApprovalFor = cleaned
  }

  return {
    maxCreditsPerAdjust,
    maxCreditsPerDay,
    maxBansPerHour,
    readRateLimitPerMin,
    writeRateLimitPerMin,
    requireApprovalFor,
    approvalTtlSeconds,
    readOnlyMode,
  }
}

export function parseStoredAgentPolicy(jsonText: string): AdminAgentPolicy {
  try {
    return normalizeAdminAgentPolicy(JSON.parse(jsonText))
  } catch {
    return { ...DEFAULT_ADMIN_AGENT_POLICY, requireApprovalFor: [...DEFAULT_ADMIN_AGENT_POLICY.requireApprovalFor] }
  }
}

export function parseStoredAgentCapabilities(jsonText: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(jsonText)
    if (!Array.isArray(parsed)) return new Set()
    const clean = validateAgentCapabilities(
      parsed.filter((item): item is string => typeof item === 'string' && /^[a-z][a-z0-9._-]{1,80}$/.test(item)),
    )
    return new Set(clean)
  } catch {
    return new Set()
  }
}

/**
 * Derives the capability allowlist open to Agent grants from the live operation registry,
 * excluding human-only capabilities and wildcards while staying open to module extensions.
 */
export function resolveAgentCapabilityWhitelist(
  registry?: { listAll(): readonly ErasedAdminOperationSpec[] } | null,
): Set<string> {
  const merged = new Set<string>(KNOWN_AGENT_CAPABILITIES)
  if (registry) {
    for (const spec of registry.listAll()) {
      if (
        spec.risk !== 'human_only' &&
        !HUMAN_ONLY_CAPABILITIES.has(spec.capability) &&
        !spec.capability.includes('*') &&
        /^[a-z][a-z0-9._-]{1,80}$/.test(spec.capability)
      ) {
        merged.add(spec.capability)
      }
    }
  }
  return merged
}

function collectSettingsPatchKeys(input: unknown): string[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return []
  const obj = input as Record<string, unknown>
  const keys: string[] = []
  for (const containerKey of ['values', 'customKv', 'configOverrides'] as const) {
    const bag = obj[containerKey]
    if (bag && typeof bag === 'object' && !Array.isArray(bag)) {
      keys.push(...Object.keys(bag as Record<string, unknown>))
    }
  }
  return keys
}

/**
 * Returns every key in a `settings.update` / `settings.test` / `notify.test` payload
 * that touches a protected infrastructure key, an agent-forbidden control key, a secret field,
 * a URL endpoint field, or an endpoint-bound secret key (resolved dynamically across plugin groups).
 */
export function findSensitiveSettingKeysInInput(input: unknown): string[] {
  const keys = collectSettingsPatchKeys(input)
  if (keys.length === 0) return []
  const patch: Record<string, string | null | undefined> = {}
  const sensitive = new Set<string>()
  for (const key of keys) {
    patch[key] = ''
    if (isProtectedConfigKey(key)) {
      sensitive.add(key)
    }
  }
  for (const touched of patchTouchesSensitiveKeys(patch)) {
    sensitive.add(touched)
  }
  return [...sensitive]
}

function scanObjectForForbiddenSecretKeys(value: unknown, path = ''): string | null {
  if (!value || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = scanObjectForForbiddenSecretKeys(value[i], `${path}[${i}]`)
      if (hit) return hit
    }
    return null
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const fieldPath = path ? `${path}.${key}` : key
    if (FORBIDDEN_APPROVAL_SECRET_KEY_RE.test(key) && typeof entry === 'string' && entry.trim().length > 0) {
      return fieldPath
    }
    const nested = scanObjectForForbiddenSecretKeys(entry, fieldPath)
    if (nested) return nested
  }
  return null
}

/**
 * Defense-in-depth guard ensuring plaintext secrets NEVER enter `starter_admin_approvals.input_json`:
 * 1) Blocks any `settings.update` touching `isSecretField`, `endpointSecretKeys`, or `PROTECTED_CONFIG_KEYS`.
 * 2) Scans approval payloads recursively for password/secret/token keys.
 */
export function assertApprovalInputContainsNoSecrets(operationId: string, parsedInput: unknown): void {
  if (operationId === 'settings.update') {
    const sensitive = findSensitiveSettingKeysInInput(parsedInput)
    if (sensitive.length > 0) {
      throw new AdminOperationError(
        'human_only_secret_setting',
        `Updating secret or endpoint-bound settings (${sensitive.join(', ')}) requires a human administrator session and cannot be queued for approval.`,
        403,
        { keys: sensitive },
      )
    }
  }
  if (operationId === 'settings.test' || operationId === 'notify.test') {
    const obj = parsedInput as Record<string, unknown> | null
    const overrides = obj?.configOverrides
    if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
      const sensitive = findSensitiveSettingKeysInInput({ values: overrides })
      if (sensitive.length > 0) {
        throw new AdminOperationError(
          'human_only_secret_setting',
          `Passing secret overrides (${sensitive.join(', ')}) cannot be queued for approval.`,
          403,
          { keys: sensitive },
        )
      }
    }
  }
  const secretKeyHit = scanObjectForForbiddenSecretKeys(parsedInput)
  if (secretKeyHit) {
    throw new AdminOperationError(
      'secret_approval_payload_forbidden',
      `Approval payload must not contain sensitive credential field "${secretKeyHit}".`,
      403,
    )
  }
}

export type PolicyDecision =
  | { readonly decision: 'allow' }
  | {
      readonly decision: 'allow_with_quota'
      readonly quotaKind: 'credits_24h' | 'bans_1h'
      readonly quotaUnits: number
      readonly quotaLimit: number
    }
  | {
      readonly decision: 'require_approval'
      readonly risk: 'medium' | 'high'
      readonly reason: string
    }

export function evaluateOperationPolicy(
  principal: AdminPrincipal,
  spec: ErasedAdminOperationSpec,
  parsedInput: unknown,
): PolicyDecision {
  if (principal.kind !== 'admin_agent') {
    if (!matchPermission(spec.capability, principal.capabilities)) {
      throw new AdminOperationError('forbidden', `Missing required capability '${spec.capability}'.`, 403)
    }
    return { decision: 'allow' }
  }

  // 1. Hard human_only boundary (never executable by any Agent).
  if (spec.risk === 'human_only' || HUMAN_ONLY_CAPABILITIES.has(spec.capability)) {
    throw new AdminOperationError(
      'human_only_operation',
      `Operation '${spec.id}' is restricted to human administrators.`,
      403,
    )
  }

  // 2. Dynamic human_only elevation: Agents can never write or override secret, URL, protected, or agent-forbidden settings.
  if (spec.id === 'settings.update' || spec.id === 'settings.test' || spec.id === 'notify.test') {
    const sensitive = findSensitiveSettingKeysInInput(parsedInput)
    if (sensitive.length > 0) {
      throw new AdminOperationError(
        'human_only_secret_setting',
        `Modifying or overriding restricted setting keys (${sensitive.join(', ')}) requires a human administrator browser session.`,
        403,
        { keys: sensitive },
      )
    }
    if (spec.id === 'settings.test' || spec.id === 'notify.test') {
      const secretHit = scanObjectForForbiddenSecretKeys(parsedInput)
      if (secretHit) {
        throw new AdminOperationError(
          'human_only_secret_setting',
          `Passing secret override field "${secretHit}" requires a human administrator browser session.`,
          403,
          { field: secretHit },
        )
      }
    }
  }

  // 3. Explicit capability check (no wildcard grant allowed for Agents).
  if (!principal.capabilities.has(spec.capability)) {
    throw new AdminOperationError(
      'capability_denied',
      `Agent lacks required capability '${spec.capability}'.`,
      403,
    )
  }

  const { policy } = principal

  // 4. Emergency read-only circuit breaker.
  if (policy.readOnlyMode && spec.mode === 'write') {
    throw new AdminOperationError(
      'agent_read_only_mode',
      'This Admin Agent is currently restricted to read-only mode.',
      403,
    )
  }

  // 5. Explicit per-agent approval list takes precedence over fast paths and quota allowances.
  if (policy.requireApprovalFor.includes(spec.id)) {
    return {
      decision: 'require_approval',
      risk: spec.risk === 'high' ? 'high' : 'medium',
      reason: `Policy requires human approval for '${spec.id}'.`,
    }
  }

  if (spec.mode === 'read') {
    return { decision: 'allow' }
  }

  // 6. Quota-governed operations: bounded execution within limits, auto-escalate to approval when exceeded.
  if (spec.id === 'users.credits.adjust') {
    const input = parsedInput as { delta?: number; previewOnly?: boolean }
    if (input.previewOnly === true) {
      return { decision: 'allow' }
    }
    const magnitude = Math.abs(Number(input.delta ?? 0))
    if (policy.maxCreditsPerAdjust === 0 || magnitude > policy.maxCreditsPerAdjust) {
      return {
        decision: 'require_approval',
        risk: 'high',
        reason: `Credit adjustment magnitude (${magnitude}) exceeds single-operation limit (${policy.maxCreditsPerAdjust}).`,
      }
    }
    if (policy.maxCreditsPerDay === 0 || magnitude > policy.maxCreditsPerDay) {
      return {
        decision: 'require_approval',
        risk: 'high',
        reason: `Credit adjustment (${magnitude}) exceeds 24-hour agent quota (${policy.maxCreditsPerDay}).`,
      }
    }
    return {
      decision: 'allow_with_quota',
      quotaKind: 'credits_24h',
      quotaUnits: magnitude,
      quotaLimit: policy.maxCreditsPerDay,
    }
  }

  if (spec.id === 'users.ban' || spec.id === 'users.unban') {
    if (policy.maxBansPerHour === 0) {
      return {
        decision: 'require_approval',
        risk: 'high',
        reason: `Agent policy requires human approval for ${spec.id} (maxBansPerHour = 0).`,
      }
    }
    return {
      decision: 'allow_with_quota',
      quotaKind: 'bans_1h',
      quotaUnits: 1,
      quotaLimit: policy.maxBansPerHour,
    }
  }

  // 7. All remaining high-risk write operations automatically route to the human approval queue.
  if (spec.risk === 'high' && !QUOTA_GOVERNED_OPERATIONS.has(spec.id)) {
    return {
      decision: 'require_approval',
      risk: 'high',
      reason: `High-risk operation '${spec.id}' requires human owner approval before execution.`,
    }
  }

  return { decision: 'allow' }
}

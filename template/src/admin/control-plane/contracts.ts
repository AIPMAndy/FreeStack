import type { D1DatabaseLike, D1PreparedLike } from '../../kernel/runtime-config.ts'

export type AdminOperationMode = 'read' | 'write'
export type AdminOperationRisk = 'low' | 'medium' | 'high' | 'human_only'
export type AdminChannel = 'web' | 'rest' | 'mcp' | 'cli' | 'approval'

export type AdminOperationGroup =
  | 'analytics'
  | 'users'
  | 'rbac'
  | 'orders'
  | 'subscriptions'
  | 'credits'
  | 'reviews'
  | 'redeem'
  | 'blog'
  | 'waitlist'
  | 'tickets'
  | 'media'
  | 'settings'
  | 'system'
  | 'audit'

export type AdminCapability = string

export interface AdminAgentPolicy {
  readonly maxCreditsPerAdjust: number
  readonly maxCreditsPerDay: number
  readonly maxBansPerHour: number
  readonly readRateLimitPerMin: number
  readonly writeRateLimitPerMin: number
  readonly requireApprovalFor: readonly string[]
  readonly approvalTtlSeconds: number
  readonly readOnlyMode: boolean
}

export type AdminPrincipal =
  | {
      readonly kind: 'human_owner'
      readonly actorId: string
      readonly userId?: string
      readonly roles: readonly string[]
      readonly capabilities: ReadonlySet<string>
      readonly authMethod: 'access' | 'account_session'
      readonly isEnvOwner: true
    }
  | {
      readonly kind: 'human_rbac'
      readonly actorId: string
      readonly userId: string
      readonly roles: readonly string[]
      readonly capabilities: ReadonlySet<string>
      readonly authMethod: 'account_session'
      readonly isEnvOwner: false
    }
  | {
      readonly kind: 'admin_agent'
      readonly actorId: string
      readonly agentId: string
      readonly keyId: string
      readonly capabilities: ReadonlySet<string>
      readonly policy: AdminAgentPolicy
    }

export interface JsonSchemaObject {
  readonly type: 'object'
  readonly properties: Readonly<Record<string, Record<string, unknown>>>
  readonly required?: readonly string[]
  readonly additionalProperties: false
}

export interface AdminPreparedStatement extends D1PreparedLike {
  bind(...values: unknown[]): AdminPreparedStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run(): Promise<{ meta?: { changes?: number } }>
}

export interface AdminDatabase extends D1DatabaseLike {
  prepare(query: string): AdminPreparedStatement
}

export interface AdminControlPlaneEnv {
  readonly COMMERCE_DB?: unknown
  readonly WAITLIST_DB?: unknown
  readonly MEDIA_DB?: unknown
  readonly MEDIA_OWNER_DB?: unknown
  readonly MEDIA_BUCKET?: unknown
  readonly MEDIA_QUEUE?: unknown
  readonly COMMERCE_MODE?: string
  readonly COMMERCE_ORIGIN?: string
  readonly COMMERCE_AUTH_SECRET?: string
  readonly RUNTIME_CONFIG_MASTER_KEY?: string
  readonly A7S_OWNER_EMAIL?: string
  readonly A7S_ADMIN_AUTH?: string
  readonly A7S_DOMAIN?: string
  readonly A7S_SITE_ID?: string
  readonly A7S_STATS_API_KEY?: string
  readonly OFFICIAL_DEMO?: string
  readonly DEMO_MODE?: string
  readonly MEDIA_OWNER_MODE?: string
  readonly TEST_PROTECTION?: string
  readonly COMMERCE_LOCAL_PREVIEW?: string
  readonly [key: string]: unknown
}

export interface AdminExecutionContext {
  readonly requestId: string
  readonly principal: AdminPrincipal
  readonly channel: AdminChannel
  readonly env: AdminControlPlaneEnv
  readonly db: AdminDatabase | null
  readonly waitlistDb?: AdminDatabase | null
  readonly mediaDb?: AdminDatabase | null
  readonly environment: 'test' | 'live' | null
  readonly origin: string
  readonly nowEpoch: number
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly approval?: { readonly approvalId: string; readonly approvedBy: string }
  readonly request?: Request
  readonly fetch?: typeof fetch
  markAuditWritten(auditId: string): void
}

export interface AdminAuditMeta {
  readonly targetType: string
  readonly targetId: string
  readonly detail: Record<string, unknown>
}

export interface AdminOperationSpec<TInput, TOutput> {
  readonly id: string
  readonly mcpName?: string
  readonly group: AdminOperationGroup
  readonly summary: string
  readonly description: string
  readonly capability: AdminCapability
  readonly mode: AdminOperationMode
  readonly risk: AdminOperationRisk
  readonly openWorld?: boolean
  readonly http: { readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; readonly path: string }
  readonly inputSchema: JsonSchemaObject
  parseInput(raw: unknown): TInput
  extractTargetId?(input: TInput): string | null
  auditMeta?(input: TInput, output: TOutput): AdminAuditMeta
  execute(input: TInput, ctx: AdminExecutionContext): Promise<TOutput>
}

export interface ErasedAdminOperationSpec {
  readonly id: string
  readonly mcpName: string
  readonly group: AdminOperationGroup
  readonly summary: string
  readonly description: string
  readonly capability: AdminCapability
  readonly mode: AdminOperationMode
  readonly risk: AdminOperationRisk
  readonly openWorld: boolean
  readonly http: { readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; readonly path: string }
  readonly inputSchema: JsonSchemaObject
  parseAndRun(
    raw: unknown,
    ctx: AdminExecutionContext,
  ): Promise<{
    parsedInput: unknown
    targetId: string | null
    output: unknown
    auditMeta?: AdminAuditMeta
  }>
  validateOnly(raw: unknown): { parsedInput: unknown; targetId: string | null }
}

export class AdminOperationError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: Record<string, unknown>

  constructor(code: string, message: string, status = 400, details?: Record<string, unknown>) {
    super(message)
    this.name = 'AdminOperationError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export function toMcpToolName(id: string): string {
  return id.replaceAll('.', '_')
}

export function defineAdminOperation<TInput, TOutput>(
  spec: AdminOperationSpec<TInput, TOutput>,
): ErasedAdminOperationSpec {
  const mcpName = spec.mcpName ?? toMcpToolName(spec.id)
  return {
    id: spec.id,
    mcpName,
    group: spec.group,
    summary: spec.summary,
    description: spec.description,
    capability: spec.capability,
    mode: spec.mode,
    risk: spec.risk,
    openWorld: Boolean(spec.openWorld),
    http: spec.http,
    inputSchema: spec.inputSchema,
    validateOnly(raw: unknown) {
      const parsedInput = spec.parseInput(raw)
      const targetId = spec.extractTargetId ? spec.extractTargetId(parsedInput) : null
      return { parsedInput, targetId }
    },
    async parseAndRun(raw: unknown, ctx: AdminExecutionContext) {
      const parsedInput = spec.parseInput(raw)
      const targetId = spec.extractTargetId ? spec.extractTargetId(parsedInput) : null
      const output = await spec.execute(parsedInput, ctx)
      const auditMeta = spec.auditMeta ? spec.auditMeta(parsedInput, output) : undefined
      return { parsedInput, targetId, output, auditMeta }
    },
  }
}

import type { AdminAgentPolicy, AdminChannel } from '../../control-plane/contracts'

export interface AdminAgentSummaryItem {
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

export interface AdminAgentKeyItem {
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

export interface AgentCapabilityTemplate {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly capabilities: readonly string[]
  readonly policy: Partial<AdminAgentPolicy>
}

export interface AgentsListResponse {
  readonly items: readonly AdminAgentSummaryItem[]
  readonly knownCapabilities: readonly string[]
  readonly templates: readonly AgentCapabilityTemplate[]
  readonly defaultPolicy: AdminAgentPolicy
}

export interface ApprovalItem {
  readonly id: string
  readonly executionId: string
  readonly agentId: string
  readonly agentName: string | null
  readonly keyId: string
  readonly operationId: string
  readonly targetId: string | null
  readonly risk: string
  readonly reason: string
  readonly input: unknown
  readonly status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'unknown' | 'expired'
  readonly expiresAt: number
  readonly decidedBy: string | null
  readonly decisionNote: string | null
  readonly decidedAt: number | null
  readonly executedAt: number | null
  readonly result: unknown
  readonly auditId: string | null
  readonly createdAt: number
}

export interface ApprovalsListResponse {
  readonly items: readonly ApprovalItem[]
  readonly total: number
  readonly pendingCount: number
  readonly page: number
  readonly pageSize: number
}

export interface ExecutionRecordItem {
  readonly id: string
  readonly actorId: string
  readonly agentId: string | null
  readonly agentName: string | null
  readonly keyId: string
  readonly channel: AdminChannel
  readonly operationId: string
  readonly targetId: string | null
  readonly status: 'pending' | 'completed' | 'failed' | 'unknown' | 'awaiting_approval'
  readonly httpStatus: number | null
  readonly approvalId: string | null
  readonly createdAt: number
  readonly completedAt: number | null
}

export interface ExecutionsListResponse {
  readonly items: readonly ExecutionRecordItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface AuditLogItem {
  readonly id: string
  readonly actor: string
  readonly action: string
  readonly targetType: string
  readonly targetId: string
  readonly detail: unknown
  readonly created: number
}

export function deriveSiteSlug(hostname: string): string {
  const cleaned = hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'my-site'
}

export function groupCapabilitiesByDomain(capabilities: readonly string[]): ReadonlyArray<readonly [string, readonly string[]]> {
  const map = new Map<string, string[]>()
  for (const cap of capabilities) {
    const parts = cap.split('.')
    const domain = parts[1] ?? 'general'
    const list = map.get(domain) ?? []
    list.push(cap)
    map.set(domain, list)
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}

export type ApprovalTargetNavigation =
  | { readonly to: '/admin/users/$id'; readonly params: { readonly id: string } }
  | { readonly to: '/admin/credits'; readonly search: { readonly accountId: string } }
  | { readonly to: '/admin/orders'; readonly search: { readonly search: string } }
  | { readonly to: '/admin/tickets'; readonly search: { readonly search: string } }
  | { readonly to: '/admin/media-jobs'; readonly search: { readonly search: string } }
  | { readonly to: '/admin/reviews' }
  | { readonly to: '/admin/posts' }

export function resolveApprovalTargetNavigation(
  operationId: string,
  targetId: string | null,
): ApprovalTargetNavigation | null {
  if (!targetId) return null
  if (operationId.startsWith('users.')) {
    if (operationId === 'users.credits.adjust') {
      return { to: '/admin/credits', search: { accountId: targetId } }
    }
    return { to: '/admin/users/$id', params: { id: targetId } }
  }
  if (operationId.startsWith('orders.')) {
    return { to: '/admin/orders', search: { search: targetId } }
  }
  if (operationId.startsWith('tickets.')) {
    return { to: '/admin/tickets', search: { search: targetId } }
  }
  if (operationId.startsWith('media.')) {
    return { to: '/admin/media-jobs', search: { search: targetId } }
  }
  if (operationId.startsWith('reviews.')) {
    return { to: '/admin/reviews' }
  }
  if (operationId.startsWith('blog.')) {
    return { to: '/admin/posts' }
  }
  return null
}

import { matchPermission } from './ceiling.ts'
import type { AdminPrincipal, ErasedAdminOperationSpec } from './contracts.ts'

interface RouteMatcher {
  readonly spec: ErasedAdminOperationSpec
  readonly segments: readonly string[]
}

export class AdminOperationRegistry {
  private readonly byId = new Map<string, ErasedAdminOperationSpec>()
  private readonly byMcpName = new Map<string, ErasedAdminOperationSpec>()
  private readonly byHttpKey = new Map<string, ErasedAdminOperationSpec>()
  private readonly matchers: RouteMatcher[] = []

  register(spec: ErasedAdminOperationSpec): this {
    if (this.byId.has(spec.id)) {
      throw new Error(`Duplicate admin operation id: ${spec.id}`)
    }
    if (this.byMcpName.has(spec.mcpName)) {
      throw new Error(`Duplicate admin MCP tool name: ${spec.mcpName}`)
    }
    const httpKey = `${spec.http.method}:${spec.http.path}`
    if (this.byHttpKey.has(httpKey)) {
      throw new Error(`Duplicate admin HTTP route: ${httpKey}`)
    }
    this.byId.set(spec.id, spec)
    this.byMcpName.set(spec.mcpName, spec)
    this.byHttpKey.set(httpKey, spec)
    this.matchers.push({
      spec,
      segments: spec.http.path.split('/').filter(Boolean),
    })
    return this
  }

  registerMany(specs: readonly ErasedAdminOperationSpec[]): this {
    for (const spec of specs) {
      if (!this.byId.has(spec.id)) {
        this.register(spec)
      }
    }
    return this
  }

  get(id: string): ErasedAdminOperationSpec | undefined {
    return this.byId.get(id) ?? this.byMcpName.get(id)
  }

  listAll(): readonly ErasedAdminOperationSpec[] {
    return [...this.byId.values()]
  }

  listForPrincipal(principal: AdminPrincipal): readonly ErasedAdminOperationSpec[] {
    return this.listAll().filter(spec => {
      if (principal.kind === 'admin_agent') {
        if (spec.risk === 'human_only') return false
        if (principal.policy.readOnlyMode && spec.mode === 'write') return false
      }
      return matchPermission(spec.capability, principal.capabilities)
    })
  }

  matchHttp(
    method: string,
    pathname: string,
  ): { spec: ErasedAdminOperationSpec; params: Record<string, string> } | null {
    const upperMethod = method.toUpperCase()
    const cleanSegments = pathname.split('/').filter(Boolean)

    // Prioritize exact static matches over parameterized paths (e.g. /users/sources vs /users/:id)
    let fallback: { spec: ErasedAdminOperationSpec; params: Record<string, string> } | null = null

    for (const matcher of this.matchers) {
      if (matcher.spec.http.method !== upperMethod) continue
      if (matcher.segments.length !== cleanSegments.length) continue
      const params: Record<string, string> = {}
      let matched = true
      let dynamicCount = 0
      for (let idx = 0; idx < matcher.segments.length; idx += 1) {
        const expected = matcher.segments[idx]!
        const actual = cleanSegments[idx]!
        if (expected.startsWith(':')) {
          dynamicCount += 1
          try {
            params[expected.slice(1)] = decodeURIComponent(actual)
          } catch {
            matched = false
            break
          }
        } else if (expected !== actual) {
          matched = false
          break
        }
      }
      if (!matched) continue
      if (dynamicCount === 0) return { spec: matcher.spec, params }
      if (!fallback) fallback = { spec: matcher.spec, params }
    }
    return fallback
  }
}

import type { RateLimitEnv } from '../../rate-limit.ts'
import { resolveAdminPrincipal, verifyAdminConfirmToken, type AdminEnv } from '../auth.ts'
import {
  ADMIN_RATE_LIMIT_BUCKETS,
  assertBoundEnvironment,
  authenticateAdminAgent,
  enforceAdminRateLimit,
  isAdminAgentControlPlaneEnabled,
} from './auth.ts'
import { matchPermission } from './ceiling.ts'
import {
  AdminOperationError,
  type AdminChannel,
  type AdminControlPlaneEnv,
  type AdminDatabase,
  type AdminPrincipal,
} from './contracts.ts'
import { buildAdminOpenApiSpec, buildOperationsCatalog } from './discovery.ts'
import { executeAdminControlPlane } from './executor.ts'
import { ADMIN_PRIVATE_HEADERS } from './http-adapter.ts'
import { listAdminExecutions, type AdminExecutionStatus } from './idempotency.ts'
import { handleAdminMcpRequest } from './mcp.ts'
import type { OpsNotifyDispatcher } from './notify-port.ts'
import { handleHumanOwnerControlPlaneRequest } from './owner-plane.ts'
import type { AdminOperationRegistry } from './registry.ts'
import { handleAdminAgentSkillRequest } from './skill.ts'

const MAX_RPC_BODY_BYTES = 256 * 1024

export interface OwnerControlPlaneRouteOptions {
  readonly request: Request
  readonly env: AdminControlPlaneEnv & AdminEnv & RateLimitEnv
  readonly registry: AdminOperationRegistry
  readonly accounts?: unknown
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly fetchImpl?: typeof fetch
  readonly nowEpoch?: number
  readonly opsNotifier?: OpsNotifyDispatcher
}

function cpJson(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(body, {
    status,
    headers: {
      ...ADMIN_PRIVATE_HEADERS,
      ...(extraHeaders ?? {}),
    },
  })
}

function assertOriginAllowed(request: Request, url: URL, requireExplicitOrigin: boolean): void {
  const origin = request.headers.get('Origin')
  if (requireExplicitOrigin) {
    if (origin !== url.origin) {
      throw new AdminOperationError('forbidden', 'Same-origin Origin header is required.', 403)
    }
  } else if (origin && origin !== url.origin) {
    throw new AdminOperationError('forbidden', 'Cross-origin requests are forbidden.', 403)
  }
  const secFetchSite = request.headers.get('Sec-Fetch-Site')
  if (secFetchSite && secFetchSite !== 'same-origin') {
    throw new AdminOperationError('forbidden', 'Cross-site request rejected.', 403)
  }
}

async function readBoundedRpcBody(request: Request): Promise<Record<string, unknown>> {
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
      if (bytes > MAX_RPC_BODY_BYTES) {
        await reader.cancel()
        throw new AdminOperationError('body_too_large', 'Request body exceeds 256 KiB limit.', 413)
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
    throw new AdminOperationError('invalid_json', 'Request body must be valid JSON.', 400)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AdminOperationError('invalid_json', 'Request body must be a JSON object.', 400)
  }
  return parsed as Record<string, unknown>
}

interface ResolvedAgentOrHumanContext {
  readonly principal: AdminPrincipal
  readonly agentName?: string
  readonly db: AdminDatabase
  readonly environment: 'test' | 'live'
  readonly origin: string
}

/**
 * Authenticates dual-channel endpoints (`/operations`, `/openapi`, `/execute`, `/executions`)
 * with strict zero-fallback: if `Authorization` is present, ONLY Bearer `a7s_adm_*` is accepted.
 */
async function authenticateAgentOrHuman(options: {
  readonly request: Request
  readonly env: AdminControlPlaneEnv & AdminEnv & RateLimitEnv
  readonly accounts?: unknown
  readonly write: boolean
  readonly foldReadRateLimit: boolean
  readonly nowEpoch: number
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly fetchImpl?: typeof fetch
}): Promise<ResolvedAgentOrHumanContext> {
  const { request, env, accounts, write, foldReadRateLimit, nowEpoch, waitUntil, fetchImpl } = options
  const url = new URL(request.url)

  if (!isAdminAgentControlPlaneEnabled(env)) {
    throw new AdminOperationError('agent_control_plane_disabled', 'Admin Agent control plane is not enabled.', 404)
  }

  if (request.headers.has('Authorization')) {
    const originHeader = request.headers.get('Origin')
    if (originHeader && originHeader !== url.origin) {
      throw new AdminOperationError('forbidden', 'Cross-origin requests are forbidden.', 403)
    }
    const agent = await authenticateAdminAgent(request, env, {
      nowEpoch,
      waitUntil,
      foldReadRateLimit,
    })
    return {
      principal: agent.principal,
      agentName: agent.agentName,
      db: agent.db,
      environment: agent.environment,
      origin: agent.origin,
    }
  }

  assertOriginAllowed(request, url, write)
  const bound = await assertBoundEnvironment(request, env)
  const principal = await resolveAdminPrincipal(request, env, accounts, fetchImpl ?? fetch)
  if (!principal || principal.kind === 'admin_agent') {
    throw new AdminOperationError('unauthorized', 'Authentication required.', 401)
  }
  if (write) {
    const token = request.headers.get('X-Owner-Confirm-Token')
    const valid = await verifyAdminConfirmToken(env, principal.actorId, token, nowEpoch)
    if (!valid) {
      throw new AdminOperationError('confirm_token_required', 'Valid X-Owner-Confirm-Token header required.', 403)
    }
  }
  return {
    principal,
    db: bound.db,
    environment: bound.environment,
    origin: bound.origin,
  }
}

export function isOwnerControlPlanePath(pathname: string): boolean {
  return (
    pathname === '/api/owner/agent/mcp' ||
    pathname === '/api/owner/agent/operations' ||
    pathname === '/api/owner/agent/openapi' ||
    pathname === '/api/owner/agent/execute' ||
    pathname === '/api/owner/agent/skill' ||
    pathname === '/api/owner/executions' ||
    pathname === '/api/owner/agents' ||
    pathname.startsWith('/api/owner/agents/') ||
    pathname === '/api/owner/approvals' ||
    pathname.startsWith('/api/owner/approvals/')
  )
}

/**
 * Unified Worker HTTP router for the Site Admin Agent Control Plane:
 * - `POST /api/owner/agent/mcp` (Bearer-only Streamable HTTP MCP 2025-11-25)
 * - `GET /api/owner/agent/operations` (capability-pruned catalog)
 * - `GET /api/owner/agent/openapi` (capability-pruned OpenAPI 3.1.0)
 * - `POST /api/owner/agent/execute` (unified typed RPC)
 * - `GET /api/owner/agent/skill?file=SKILL.md|admin-client.mjs` (self-hosted skill)
 * - `GET /api/owner/executions` (execution ledger with Request-Id/status/operation filters)
 * - `/api/owner/agents/*` & `/api/owner/approvals/*` (human browser-only credential & approval plane)
 */
export async function handleOwnerControlPlaneRequest(
  options: OwnerControlPlaneRouteOptions,
): Promise<Response> {
  const { request, env, registry, accounts, waitUntil, fetchImpl, opsNotifier } = options
  const nowEpoch = options.nowEpoch ?? Math.floor(Date.now() / 1000)
  const url = new URL(request.url)
  const path = url.pathname
  const method = request.method.toUpperCase()

  if (path === '/api/owner/agent/skill') {
    return handleAdminAgentSkillRequest(request, env)
  }

  if (path === '/api/owner/agent/mcp') {
    return handleAdminMcpRequest({
      request,
      env,
      registry,
      waitUntil,
      fetchImpl,
      nowEpoch,
      opsNotifier,
    })
  }

  if (
    path === '/api/owner/agents' ||
    path.startsWith('/api/owner/agents/') ||
    path === '/api/owner/approvals' ||
    path.startsWith('/api/owner/approvals/')
  ) {
    return handleHumanOwnerControlPlaneRequest({
      request,
      env,
      registry,
      accounts,
      waitUntil,
      fetchImpl,
      nowEpoch,
    })
  }

  try {
    if (path === '/api/owner/agent/operations') {
      if (method !== 'GET') return cpJson({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
      const auth = await authenticateAgentOrHuman({
        request,
        env,
        accounts,
        write: false,
        foldReadRateLimit: true,
        nowEpoch,
        waitUntil,
        fetchImpl,
      })
      return cpJson(
        buildOperationsCatalog(registry, auth.principal, {
          origin: auth.origin,
          environment: auth.environment,
        }),
      )
    }

    if (path === '/api/owner/agent/openapi') {
      if (method !== 'GET') return cpJson({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
      const auth = await authenticateAgentOrHuman({
        request,
        env,
        accounts,
        write: false,
        foldReadRateLimit: true,
        nowEpoch,
        waitUntil,
        fetchImpl,
      })
      return cpJson(buildAdminOpenApiSpec(registry, auth.principal, auth.origin))
    }

    if (path === '/api/owner/executions') {
      if (method !== 'GET') return cpJson({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
      const auth = await authenticateAgentOrHuman({
        request,
        env,
        accounts,
        write: false,
        foldReadRateLimit: true,
        nowEpoch,
        waitUntil,
        fetchImpl,
      })
      if (!matchPermission('admin.audit.read', auth.principal.capabilities)) {
        throw new AdminOperationError('capability_denied', "Missing required capability 'admin.audit.read'.", 403)
      }
      const statusParam = url.searchParams.get('status') ?? undefined
      const allowedStatuses = new Set(['pending', 'completed', 'failed', 'unknown', 'awaiting_approval'])
      const status = statusParam && allowedStatuses.has(statusParam) ? (statusParam as AdminExecutionStatus) : undefined
      const channelParam = url.searchParams.get('channel') ?? undefined
      const allowedChannels = new Set(['web', 'rest', 'mcp', 'cli', 'approval'])
      const channel = channelParam && allowedChannels.has(channelParam) ? (channelParam as AdminChannel) : undefined
      const page = Number(url.searchParams.get('page') ?? '1')
      const pageSize = Number(url.searchParams.get('pageSize') ?? '25')
      return cpJson(
        await listAdminExecutions(auth.db, auth.principal, {
          requestId: url.searchParams.get('requestId') ?? undefined,
          agentId: url.searchParams.get('agentId') ?? undefined,
          operationId: url.searchParams.get('operationId') ?? undefined,
          status,
          channel,
          page: Number.isSafeInteger(page) ? page : 1,
          pageSize: Number.isSafeInteger(pageSize) ? pageSize : 25,
        }),
      )
    }

    if (path === '/api/owner/agent/execute') {
      if (method !== 'POST') return cpJson({ error: 'method_not_allowed' }, 405, { Allow: 'POST' })

      // Authenticate strictly BEFORE parsing request body so unauthenticated callers always receive 401/403 (never 400).
      const auth = await authenticateAgentOrHuman({
        request,
        env,
        accounts,
        write: false,
        foldReadRateLimit: false,
        nowEpoch,
        waitUntil,
        fetchImpl,
      })
      if (auth.principal.kind !== 'admin_agent') {
        assertOriginAllowed(request, url, true)
      }

      const enforceAgentRead = async () => {
        if (auth.principal.kind !== 'admin_agent') return
        await enforceAdminRateLimit({
          db: auth.db,
          env,
          request,
          bucket: ADMIN_RATE_LIMIT_BUCKETS.agentRead,
          subject: auth.principal.keyId,
          subjectLimitOverride: auth.principal.policy.readRateLimitPerMin,
          nowEpoch,
        })
      }

      let body: Record<string, unknown>
      try {
        body = await readBoundedRpcBody(request)
      } catch (error) {
        await enforceAgentRead()
        throw error
      }
      const operationId = typeof body.operation === 'string' ? body.operation.trim() : ''
      if (!operationId) {
        await enforceAgentRead()
        throw new AdminOperationError('invalid_input', 'Field "operation" is required.', 400)
      }
      const spec = registry.get(operationId)
      const isWrite = !spec || spec.mode === 'write'
      let writeRateLimitApplied = false

      if (auth.principal.kind === 'admin_agent') {
        if (spec && spec.mode === 'write') {
          await enforceAdminRateLimit({
            db: auth.db,
            env,
            request,
            bucket: ADMIN_RATE_LIMIT_BUCKETS.agentWrite,
            subject: auth.principal.keyId,
            subjectLimitOverride: auth.principal.policy.writeRateLimitPerMin,
            nowEpoch,
          })
          writeRateLimitApplied = true
        } else {
          // Covers read operations AND unknown operations so probes/replays never bypass rate limits.
          await enforceAgentRead()
        }
      } else if (isWrite) {
        const token = request.headers.get('X-Owner-Confirm-Token')
        const valid = await verifyAdminConfirmToken(env, auth.principal.actorId, token, nowEpoch)
        if (!valid) {
          throw new AdminOperationError('confirm_token_required', 'Valid X-Owner-Confirm-Token header required.', 403)
        }
      }

      const headerKey = request.headers.get('Idempotency-Key')?.trim() ?? ''
      const bodyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : ''
      if (headerKey && bodyKey && headerKey !== bodyKey) {
        throw new AdminOperationError(
          'idempotency_key_mismatch',
          'Header Idempotency-Key and body idempotencyKey do not match.',
          400,
        )
      }
      const idempotencyKey = headerKey || bodyKey || null
      const requestedChannel = request.headers.get('X-A7s-Channel')?.trim().toLowerCase()
      const channel: AdminChannel =
        auth.principal.kind === 'admin_agent'
          ? requestedChannel === 'cli'
            ? 'cli'
            : 'rest'
          : 'web'

      const result = await executeAdminControlPlane({
        registry,
        operationId,
        rawInput: body.input === undefined ? {} : body.input,
        principal: auth.principal,
        agentName: auth.agentName,
        channel,
        env,
        db: auth.db,
        environment: auth.environment,
        origin: auth.origin,
        idempotencyKey,
        request,
        writeRateLimitApplied,
        waitUntil,
        fetchImpl,
        nowEpoch,
        opsNotifier,
      })

      const extraHeaders: Record<string, string> = {
        'X-Request-Id': result.requestId,
        ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}),
      }

      if (result.approval) {
        return cpJson(
          {
            ok: true,
            requestId: result.requestId,
            replayed: result.replayed,
            approval: result.approval,
          },
          202,
          extraHeaders,
        )
      }

      if (!result.ok) {
        return cpJson(
          {
            ok: false,
            requestId: result.requestId,
            replayed: result.replayed,
            error: result.error?.code ?? 'operation_failed',
            message: result.error?.message ?? 'Operation failed.',
            ...(result.error?.details ? { details: result.error.details } : {}),
          },
          result.httpStatus,
          extraHeaders,
        )
      }

      return cpJson(
        {
          ok: true,
          requestId: result.requestId,
          replayed: result.replayed,
          data: result.data,
        },
        result.httpStatus,
        extraHeaders,
      )
    }

    return cpJson({ error: 'not_found' }, 404)
  } catch (error) {
    if (error instanceof AdminOperationError) {
      const extra: Record<string, string> = {}
      if (error.status === 401) extra['WWW-Authenticate'] = 'Bearer realm="a7s-admin"'
      if (error.status === 429 && error.details?.retryAfter) {
        extra['Retry-After'] = String(error.details.retryAfter)
      }
      if (error.details?.requestId) {
        extra['X-Request-Id'] = String(error.details.requestId)
      }
      return cpJson(
        {
          ok: false,
          error: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
        error.status,
        extra,
      )
    }
    return cpJson({ ok: false, error: 'internal_error' }, 500)
  }
}

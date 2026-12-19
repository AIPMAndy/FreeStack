import type { RateLimitEnv } from '../../rate-limit.ts'
import {
  issueAdminConfirmToken,
  resolveAdminPrincipal,
  verifyAdminConfirmToken,
  type AdminEnv,
} from '../auth.ts'
import { readReport } from '../report.ts'
import { countPendingApprovals } from './approvals.ts'
import { authenticateAdminAgent, isAdminAgentControlPlaneEnabled, isHumanOwnerControlPlaneEnabled } from './auth.ts'
import { matchPermission } from './ceiling.ts'
import {
  handleViewAsAdminHttpRequest,
  VIEW_AS_EXIT_PATH,
  VIEW_AS_START_PATH,
  VIEW_AS_STATUS_PATH,
  withViewAsGuard,
} from '../../kernel/view-as-guard.ts'
import {
  AdminOperationError,
  type AdminChannel,
  type AdminControlPlaneEnv,
  type AdminDatabase,
  type AdminExecutionContext,
  type AdminPrincipal,
  type JsonSchemaObject,
} from './contracts.ts'
import { executeAdminControlPlane } from './executor.ts'
import type { OpsNotifyDispatcher } from './notify-port.ts'
import type { AdminOperationRegistry } from './registry.ts'

export const ADMIN_PRIVATE_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
}

const MAX_BODY_BYTES = 256 * 1024

export interface AdminApiRequestOptions {
  readonly request: Request
  readonly env: AdminControlPlaneEnv & AdminEnv & RateLimitEnv
  readonly registry: AdminOperationRegistry
  readonly accounts?: unknown
  readonly installedModules?: readonly string[]
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly fetch?: typeof fetch
  readonly nowEpoch?: number
  readonly opsNotifier?: OpsNotifyDispatcher
}

function adminJson(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(body, {
    status,
    headers: {
      ...ADMIN_PRIVATE_HEADERS,
      ...(extraHeaders ?? {}),
    },
  })
}

function withPrivateHeaders(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(ADMIN_PRIVATE_HEADERS)) {
    headers.set(key, value)
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function isSameOriginBrowserRequest(request: Request, url: URL, isWrite: boolean): boolean {
  const origin = request.headers.get('Origin')
  if (isWrite) {
    if (origin !== url.origin) return false
  } else if (origin && origin !== url.origin) {
    return false
  }
  const secFetchSite = request.headers.get('Sec-Fetch-Site')
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return false
  }
  return true
}

async function readBoundedJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? ''
  if (!contentType.startsWith('application/json')) {
    throw new AdminOperationError('invalid_content_type', 'Content-Type must be application/json', 400)
  }
  const reader = request.body?.getReader()
  if (!reader) return {}
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytesRead = 0
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        text += decoder.decode()
        break
      }
      bytesRead += value.byteLength
      if (bytesRead > MAX_BODY_BYTES) {
        await reader.cancel()
        throw new AdminOperationError('body_too_large', 'Request body exceeds 256 KiB limit', 413)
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
    throw new AdminOperationError('invalid_json', 'Request body must be valid JSON', 400)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AdminOperationError('invalid_json', 'Request body must be a JSON object', 400)
  }
  return parsed as Record<string, unknown>
}

function coerceQueryParams(searchParams: URLSearchParams, schema: JsonSchemaObject): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const props = schema.properties ?? {}
  for (const [key, value] of searchParams.entries()) {
    const propSchema = props[key]
    if (!propSchema) {
      out[key] = value
      continue
    }
    const type = propSchema.type
    const allows = (expected: string) => type === expected || (Array.isArray(type) && type.includes(expected))
    if (allows('integer')) {
      const n = Number(value)
      out[key] = value !== '' && Number.isSafeInteger(n) ? n : value
    } else if (allows('number')) {
      const n = Number(value)
      out[key] = value !== '' && Number.isFinite(n) ? n : value
    } else if (allows('boolean')) {
      if (value === 'true' || value === '1') out[key] = true
      else if (value === 'false' || value === '0') out[key] = false
      else out[key] = value
    } else {
      out[key] = value
    }
  }
  return out
}

function resolveCommerceEnvironment(env: AdminControlPlaneEnv): 'test' | 'live' | null {
  if (env.OFFICIAL_DEMO === 'true' || env.MEDIA_OWNER_MODE === 'true') return null
  if (env.TEST_PROTECTION === 'true' || env.DEMO_MODE !== 'false') return null
  if (env.COMMERCE_MODE === 'test' || env.COMMERCE_MODE === 'live') return env.COMMERCE_MODE
  return null
}

function resolveDb(candidate: unknown): AdminDatabase | null {
  if (candidate && typeof candidate === 'object' && 'prepare' in candidate && 'batch' in candidate) {
    return candidate as AdminDatabase
  }
  return null
}

async function readAdminBadges(
  db: AdminDatabase | null,
  mediaDb: AdminDatabase | null,
  environment: 'test' | 'live' | null,
  nowEpoch: number,
): Promise<{ pendingReviews: number; openTickets: number; failedMediaJobs: number; pendingApprovals: number }> {
  const badges = { pendingReviews: 0, openTickets: 0, failedMediaJobs: 0, pendingApprovals: 0 }
  if (db && environment) {
    try {
      const [refundReviews, exceptionReviews, openDisputes] = await Promise.all([
        db
          .prepare(
            `SELECT COUNT(*) AS cnt
               FROM starter_refunds r
               LEFT JOIN starter_review_resolutions rr
                 ON rr.kind = 'refund' AND rr.provider = r.provider AND rr.environment = r.environment AND rr.ref = r.refund_ref
              WHERE r.environment = ? AND r.status = 'review' AND rr.resolved_at IS NULL`,
          )
          .bind(environment)
          .first<{ cnt: number }>(),
        db
          .prepare(
            `SELECT COUNT(*) AS cnt
               FROM starter_billing_reviews r
               LEFT JOIN starter_review_resolutions rr
                 ON rr.kind = 'exception' AND rr.provider = r.provider AND rr.environment = r.environment AND rr.ref = r.event_ref
              WHERE r.environment = ? AND rr.resolved_at IS NULL`,
          )
          .bind(environment)
          .first<{ cnt: number }>(),
        db
          .prepare(
            `SELECT COUNT(*) AS cnt
               FROM starter_payment_disputes
              WHERE environment = ? AND status = 'open'`,
          )
          .bind(environment)
          .first<{ cnt: number }>()
          .catch(() => ({ cnt: 0 })),
      ])
      badges.pendingReviews =
        Number(refundReviews?.cnt ?? 0) + Number(exceptionReviews?.cnt ?? 0) + Number(openDisputes?.cnt ?? 0)
    } catch {
      // Tables may not exist on minimal sites.
    }
  }
  if (db) {
    try {
      const row = await db
        .prepare("SELECT COUNT(*) AS cnt FROM starter_support_tickets WHERE status IN ('open', 'pending')")
        .bind()
        .first<{ cnt: number }>()
      badges.openTickets = Number(row?.cnt ?? 0)
    } catch {
      // Pre-0009 or base site without support table.
    }
    badges.pendingApprovals = await countPendingApprovals(db, nowEpoch)
  }
  const jobsDb = mediaDb ?? db
  if (jobsDb) {
    try {
      const row = await jobsDb
        .prepare("SELECT COUNT(*) AS cnt FROM starter_media_jobs WHERE status IN ('failed', 'needs_review')")
        .bind()
        .first<{ cnt: number }>()
      badges.failedMediaJobs = Number(row?.cnt ?? 0)
    } catch {
      // Media jobs table not installed.
    }
  }
  return badges
}

export function buildExecutionContext(args: {
  principal: AdminPrincipal
  channel: AdminChannel
  env: AdminControlPlaneEnv
  origin: string
  request?: Request
  waitUntil?: (promise: Promise<unknown>) => void
  fetchImpl?: typeof fetch
  nowEpoch?: number
}): AdminExecutionContext {
  const db = resolveDb(args.env.COMMERCE_DB)
  const waitlistDb = resolveDb(args.env.WAITLIST_DB) ?? db
  const mediaDb = resolveDb(args.env.MEDIA_OWNER_DB) ?? resolveDb(args.env.MEDIA_DB) ?? db
  const environment = resolveCommerceEnvironment(args.env)
  return {
    requestId: crypto.randomUUID(),
    principal: args.principal,
    channel: args.channel,
    env: args.env,
    db,
    waitlistDb,
    mediaDb,
    environment,
    origin: args.origin,
    nowEpoch: args.nowEpoch ?? Math.floor(Date.now() / 1000),
    waitUntil: args.waitUntil,
    request: args.request,
    fetch: args.fetchImpl ?? fetch,
    markAuditWritten() {
      // Tracked by outer audit executors when needed.
    },
  }
}

export async function handleAdminApiRequest(options: AdminApiRequestOptions): Promise<Response> {
  return withViewAsGuard(
    options.request,
    options.env as unknown as Parameters<typeof withViewAsGuard>[1],
    () => handleAdminApiRequestInner(options),
    options.waitUntil,
  )
}

async function handleAdminApiRequestInner(options: AdminApiRequestOptions): Promise<Response> {
  const { request, env, registry, accounts, installedModules = [], waitUntil, opsNotifier } = options
  const fetchImpl = options.fetch ?? fetch
  const url = new URL(request.url)
  const method = request.method.toUpperCase()
  const isWrite = !['GET', 'HEAD'].includes(method)
  const nowEpoch = options.nowEpoch ?? Math.floor(Date.now() / 1000)

  if (env.OFFICIAL_DEMO === 'true') {
    return adminJson({ error: 'forbidden', status: 'denied' }, 403)
  }

  if (
    url.pathname === VIEW_AS_START_PATH ||
    /^\/api\/admin\/users\/[^/]+\/view-as\/start$/.test(url.pathname) ||
    url.pathname === VIEW_AS_EXIT_PATH ||
    url.pathname === VIEW_AS_STATUS_PATH
  ) {
    return handleViewAsAdminHttpRequest(request, env as unknown as Parameters<typeof handleViewAsAdminHttpRequest>[1], {
      nowEpoch,
      waitUntil,
      resolvePrincipal: req => resolveAdminPrincipal(req, env, accounts, fetchImpl),
      verifyConfirmToken: (req, actorId) =>
        verifyAdminConfirmToken(env, actorId, req.headers.get('X-Owner-Confirm-Token')),
    })
  }

  let principal: AdminPrincipal | null = null
  let agentName: string | undefined
  let db = resolveDb(env.COMMERCE_DB)
  let environment = resolveCommerceEnvironment(env)
  let boundOrigin = url.origin

  if (request.headers.has('Authorization')) {
    const originHeader = request.headers.get('Origin')
    if (originHeader && originHeader !== url.origin) {
      return adminJson({ error: 'forbidden', status: 'denied' }, 403)
    }
    const secFetchSite = request.headers.get('Sec-Fetch-Site')
    if (secFetchSite && secFetchSite !== 'same-origin') {
      return adminJson({ error: 'forbidden', status: 'denied' }, 403)
    }
    try {
      const authenticated = await authenticateAdminAgent(request, env, {
        nowEpoch,
        waitUntil,
        foldReadRateLimit: !isWrite,
      })
      principal = authenticated.principal
      agentName = authenticated.agentName
      db = authenticated.db
      environment = authenticated.environment
      boundOrigin = authenticated.origin
    } catch (error) {
      if (error instanceof AdminOperationError) {
        const extra: Record<string, string> = {}
        if (error.status === 401) extra['WWW-Authenticate'] = 'Bearer realm="a7s-admin"'
        if (error.status === 429 && error.details?.retryAfter) {
          extra['Retry-After'] = String(error.details.retryAfter)
        }
        return adminJson(
          {
            error: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {}),
          },
          error.status,
          extra,
        )
      }
      return adminJson({ error: 'unauthorized', status: 'denied' }, 401, {
        'WWW-Authenticate': 'Bearer realm="a7s-admin"',
      })
    }
  } else {
    principal = await resolveAdminPrincipal(request, env, accounts, fetchImpl)
    if (!principal) {
      return adminJson({ error: 'forbidden', status: 'denied' }, 403)
    }
    if (principal.kind !== 'admin_agent' && !isSameOriginBrowserRequest(request, url, isWrite)) {
      return adminJson({ error: 'forbidden', status: 'denied' }, 403)
    }
  }

  const mediaDb = resolveDb(env.MEDIA_OWNER_DB) ?? resolveDb(env.MEDIA_DB) ?? db

  // Session bootstrap endpoint for the React Admin Shell (strictly human browser only; never issues confirmToken to Agents).
  if (url.pathname === '/api/admin/session' && method === 'GET') {
    if (principal.kind === 'admin_agent') {
      return adminJson(
        { error: 'human_browser_only', message: 'Admin session bootstrap is restricted to human browser sessions.' },
        403,
      )
    }
    const confirmToken = await issueAdminConfirmToken(env, principal.actorId)
    const badges = await readAdminBadges(db, mediaDb, environment, nowEpoch)
    const allowedOperations = registry.listForPrincipal(principal).map(spec => spec.id)
    const principalUserId = 'userId' in principal ? (principal.userId ?? null) : null
    let displayName: string | null = null
    const siteMeta: {
      brandName: string | null
      brandLogoUrl: string | null
      defaultLocale: string | null
      sidebarDefault: 'expanded' | 'collapsed'
    } = {
      brandName: typeof env.BRAND_NAME === 'string' && env.BRAND_NAME.trim() ? env.BRAND_NAME.trim() : null,
      brandLogoUrl:
        typeof env.BRAND_LOGO_URL === 'string' && env.BRAND_LOGO_URL.trim() ? env.BRAND_LOGO_URL.trim() : null,
      defaultLocale:
        typeof env.DEFAULT_LOCALE === 'string' && env.DEFAULT_LOCALE.trim() ? env.DEFAULT_LOCALE.trim() : null,
      sidebarDefault: env.ADMIN_SIDEBAR_DEFAULT === 'collapsed' ? 'collapsed' : 'expanded',
    }
    if (db) {
      if (principalUserId) {
        try {
          const pref = await db
            .prepare('SELECT display_name AS displayName FROM starter_preferences WHERE user_id = ?')
            .bind(principalUserId)
            .first<{ displayName: string | null }>()
          if (pref?.displayName?.trim()) displayName = pref.displayName.trim()
        } catch {
          // Preferences table may not exist in minimal setups.
        }
      }
      try {
        const cfgRows = await db
          .prepare(
            "SELECT key, value FROM starter_runtime_config WHERE encrypted = 0 AND key IN ('BRAND_NAME', 'BRAND_LOGO_URL', 'DEFAULT_LOCALE', 'ADMIN_SIDEBAR_DEFAULT')",
          )
          .bind()
          .all<{ key: string; value: string }>()
        for (const row of cfgRows.results ?? []) {
          const val = typeof row.value === 'string' ? row.value.trim() : ''
          if (!val) continue
          if (row.key === 'BRAND_NAME') siteMeta.brandName = val
          else if (row.key === 'BRAND_LOGO_URL') siteMeta.brandLogoUrl = val
          else if (row.key === 'DEFAULT_LOCALE') siteMeta.defaultLocale = val
          else if (row.key === 'ADMIN_SIDEBAR_DEFAULT') {
            siteMeta.sidebarDefault = val === 'collapsed' ? 'collapsed' : 'expanded'
          }
        }
      } catch {
        // Runtime config table may not exist before 0009.
      }
    }
    return adminJson({
      principal: {
        kind: principal.kind,
        actorId: principal.actorId,
        userId: principalUserId,
        displayName,
        roles: 'roles' in principal ? [...principal.roles] : [],
        capabilities: [...principal.capabilities],
        isEnvOwner: principal.kind === 'human_owner' && principal.isEnvOwner,
      },
      site: siteMeta,
      confirmToken,
      installedModules: [...installedModules],
      canPersist: Boolean(db),
      agentControlPlaneEnabled: isAdminAgentControlPlaneEnabled(env),
      humanControlPlaneEnabled: isHumanOwnerControlPlaneEnabled(env),
      environment,
      badges,
      operations: allowedOperations,
    })
  }

  // Backward-compatible legacy A7s analytics endpoint (preserving exact status codes & strict query check).
  if (url.pathname === '/api/admin/analytics') {
    if (method !== 'GET') {
      return adminJson({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
    }
    if (!matchPermission('admin.analytics.read', principal.capabilities)) {
      return adminJson({ error: 'forbidden', status: 'denied' }, 403)
    }
    const days = url.searchParams.get('days') ?? '7'
    if (
      url.searchParams.size > 1 ||
      [...url.searchParams.keys()].some(k => k !== 'days') ||
      !['7', '14', '30'].includes(days)
    ) {
      return adminJson({ status: 'invalid' }, 400)
    }
    const result = await readReport(env, Number(days), fetchImpl)
    const status = result.status === 'limited' ? 429 : ['ok', 'setup'].includes(result.status) ? 200 : 502
    return adminJson(
      result,
      status,
      'retry' in result && result.retry ? { 'Retry-After': String(result.retry) } : undefined,
    )
  }

  const matched = registry.matchHttp(method, url.pathname)
  if (!matched) {
    const otherMethods = (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).filter(
      candidate => candidate !== method && registry.matchHttp(candidate, url.pathname) !== null,
    )
    if (otherMethods.length > 0) {
      return adminJson({ error: 'method_not_allowed' }, 405, { Allow: otherMethods.join(', ') })
    }
    return adminJson({ error: 'not_found' }, 404)
  }

  const { spec, params } = matched

  if (principal.kind === 'admin_agent' && spec.risk === 'human_only') {
    return adminJson(
      { error: 'human_only_operation', message: `Operation '${spec.id}' requires a human administrator` },
      403,
    )
  }

  if (!matchPermission(spec.capability, principal.capabilities)) {
    return adminJson(
      { error: 'forbidden', message: `Missing required capability '${spec.capability}'` },
      403,
    )
  }

  if (isWrite && principal.kind !== 'admin_agent') {
    const providedToken = request.headers.get('X-Owner-Confirm-Token')
    const valid = await verifyAdminConfirmToken(env, principal.actorId, providedToken)
    if (!valid) {
      return adminJson(
        { error: 'confirm_token_required', message: 'Valid X-Owner-Confirm-Token header is required for write operations' },
        403,
      )
    }
  }

  try {
    let rawInput: Record<string, unknown> = {}
    if (method === 'GET' || method === 'DELETE') {
      rawInput = {
        ...coerceQueryParams(url.searchParams, spec.inputSchema),
        ...params,
      }
      if (method === 'DELETE' && request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
        const bodyInput = await readBoundedJsonBody(request)
        rawInput = { ...rawInput, ...bodyInput, ...params }
      }
    } else {
      const bodyInput = await readBoundedJsonBody(request)
      rawInput = { ...bodyInput, ...params }
    }

    // Single execution boundary invariant (P0-1): ALL Admin Agent calls on /api/admin/* MUST route through
    // `executeAdminControlPlane` so readOnlyMode, quotas, approvals, rate limits, idempotency, and audit cannot be bypassed.
    if (principal.kind === 'admin_agent') {
      const requestedChannel = request.headers.get('X-A7s-Channel')?.trim().toLowerCase()
      const agentChannel: AdminChannel = requestedChannel === 'cli' ? 'cli' : 'rest'
      const result = await executeAdminControlPlane({
        registry,
        operationId: spec.id,
        rawInput,
        principal,
        agentName,
        channel: agentChannel,
        env,
        db,
        environment,
        origin: boundOrigin,
        idempotencyKey: request.headers.get('Idempotency-Key')?.trim() || null,
        request,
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
        return adminJson(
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
        return adminJson(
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
      if (result.data instanceof Response) {
        const res = withPrivateHeaders(result.data)
        const headers = new Headers(res.headers)
        for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v)
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
      }
      return adminJson(result.data, result.httpStatus, extraHeaders)
    }

    const ctx = buildExecutionContext({
      principal,
      channel: 'web',
      env,
      origin: boundOrigin,
      request,
      waitUntil,
      fetchImpl,
      nowEpoch,
    })

    const { output } = await spec.parseAndRun(rawInput, ctx)
    if (output instanceof Response) {
      return withPrivateHeaders(output)
    }
    return adminJson(output, 200)
  } catch (error) {
    if (error instanceof AdminOperationError) {
      const extra: Record<string, string> = {}
      if (error.status === 429 && error.details?.retryAfter) {
        extra['Retry-After'] = String(error.details.retryAfter)
      }
      if (error.details?.requestId) {
        extra['X-Request-Id'] = String(error.details.requestId)
      }
      return adminJson(
        {
          error: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
        error.status,
        extra,
      )
    }
    if (error && typeof error === 'object' && 'code' in error && 'status' in error) {
      const code = String((error as { code: unknown }).code)
      const status = Number((error as { status: unknown }).status)
      if (Number.isSafeInteger(status) && status >= 400 && status <= 599) {
        return adminJson({ error: code }, status)
      }
    }
    if (error instanceof Error && error.message.includes('last_owner_protected')) {
      return adminJson({ error: 'last_owner_protected', message: 'Last active owner is protected' }, 409)
    }
    return adminJson({ error: 'internal_error' }, 500)
  }
}

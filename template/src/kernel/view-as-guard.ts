/**
 * Self-contained kernel guard for human-only, read-only, 15-minute scoped View-As sessions.
 *
 * Zero imports from modules/commerce so non-commerce templates, commerce entrypoints, media
 * entrypoints, server.ts, and Node tests can all import it without cross-boundary coupling.
 */

export const VIEW_AS_CAPABILITY = 'admin.users.view_as'
export const VIEW_AS_TTL_SECONDS = 900
export const VIEW_AS_EXIT_PATH = '/api/admin/view-as/exit'
export const VIEW_AS_START_PATH = '/api/admin/view-as/start'
export const VIEW_AS_STATUS_PATH = '/api/admin/view-as/status'
export const VIEW_AS_READ_ONLY_MESSAGE = 'Write operations are blocked in read-only View-As mode.'

export interface ViewAsPublicBanner {
  readonly active: boolean
  readonly sessionId?: string
  readonly targetUserId?: string
  readonly targetDisplayName?: string
  readonly targetAccountId?: string
  readonly expiresAt?: number
}

export interface ActiveViewAsSession {
  readonly sessionId: string
  readonly tokenHash: string
  readonly adminActorId: string
  readonly adminUserId: string | null
  readonly adminSessionHash: string | null
  readonly targetUserId: string
  readonly targetAccountId: string
  readonly targetDisplayName: string
  readonly targetEmailVerified: boolean
  readonly targetAccountKind: 'personal' | 'team'
  readonly targetRole: 'owner' | 'member'
  readonly reason: string
  readonly createdAt: number
  readonly expiresAt: number
}

interface D1PreparedLike {
  bind(...values: unknown[]): D1PreparedLike
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run(): Promise<unknown>
}

interface D1DatabaseLike {
  prepare(query: string): D1PreparedLike
  batch<T = unknown>(statements: D1PreparedLike[]): Promise<T[]>
}

export interface ViewAsEnvLike {
  COMMERCE_DB?: unknown
  COMMERCE_AUTH_SECRET?: string
  COMMERCE_COOKIE_PREFIX?: string
  COMMERCE_ORIGIN?: string
  COMMERCE_MODE?: string
  A7S_OWNER_EMAIL?: string
  A7S_ADMIN_AUTH?: string
  DEMO_MODE?: string
  OFFICIAL_DEMO?: string
  MEDIA_OWNER_MODE?: string
  TEST_PROTECTION?: string
  COMMERCE_LOCAL_PREVIEW?: string
}

const SAFE_PREFIX_RE = /^[a-z][a-z0-9_-]{0,23}$/

function asDb(candidate: unknown): D1DatabaseLike | null {
  if (candidate && typeof candidate === 'object' && 'prepare' in candidate && 'batch' in candidate) {
    return candidate as D1DatabaseLike
  }
  return null
}

function sanitizeCookiePrefix(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/g, '')
    .slice(0, 24)
  return SAFE_PREFIX_RE.test(cleaned) ? cleaned : ''
}

export function resolveViewAsCookiePrefix(env: ViewAsEnvLike, url?: URL | null): string {
  const explicit = sanitizeCookiePrefix(env.COMMERCE_COOKIE_PREFIX)
  if (explicit) return explicit
  if (url && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    const projectName = (globalThis as { __FREESTACK_STARTER_NAME__?: unknown }).__FREESTACK_STARTER_NAME__
    const normalized = typeof projectName === 'string' ? projectName.trim().toLowerCase() : ''
    if (normalized && normalized !== 'freestack' && normalized !== 'a7s-builder' && normalized !== 'a7s-starter') {
      const derived = sanitizeCookiePrefix(normalized.replace(/-/g, '_'))
      if (derived && derived !== 'starter') return derived
    }
  }
  return 'starter'
}

export function viewAsCookieName(env: ViewAsEnvLike, url?: URL | null): string {
  return `${resolveViewAsCookiePrefix(env, url)}_view_as`
}

function sessionCookieNames(env: ViewAsEnvLike, url?: URL | null): string[] {
  const primary = `${resolveViewAsCookiePrefix(env, url)}_account`
  return primary === 'starter_account' ? ['starter_account'] : [primary, 'starter_account']
}

export function readCookieValues(cookieHeader: string | null): Map<string, string> {
  const map = new Map<string, string>()
  if (!cookieHeader) return map
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    if (!map.has(key)) map.set(key, part.slice(eq + 1).trim())
  }
  return map
}

export function getViewAsCookieValue(request: Request, env: ViewAsEnvLike): string | null {
  let url: URL | null = null
  try {
    url = new URL(request.url)
  } catch {
    url = null
  }
  const name = viewAsCookieName(env, url)
  const value = readCookieValues(request.headers.get('Cookie')).get(name)
  return value ? value : null
}

export function hasViewAsCookie(request: Request, env: ViewAsEnvLike): boolean {
  return getViewAsCookieValue(request, env) !== null
}

function isHttpsUrl(url: URL): boolean {
  return url.protocol === 'https:'
}

export function formatViewAsCookie(env: ViewAsEnvLike, url: URL, value: string, maxAge: number): string {
  const name = viewAsCookieName(env, url)
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${isHttpsUrl(url) ? '; Secure' : ''}`
}

export function clearViewAsCookie(env: ViewAsEnvLike, url: URL): string {
  return formatViewAsCookie(env, url, '', 0)
}

const textEncoder = new TextEncoder()

function hexOf(buffer: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('')
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hexOf(await crypto.subtle.sign('HMAC', key, textEncoder.encode(message)))
}

export async function sha256Hex(text: string): Promise<string> {
  return hexOf(await crypto.subtle.digest('SHA-256', textEncoder.encode(text)))
}

const COOKIE_TOKEN_RE = /^v1\.([a-f0-9]{32})\.([a-f0-9]{64})$/

export async function buildViewAsCookieValue(sessionId: string, secret: string): Promise<string> {
  const hmac = await hmacHex(secret, 'freestack:view-as:v1:' + sessionId)
  return `v1.${sessionId}.${hmac}`
}

export async function verifyViewAsCookieValue(value: string, secret: string): Promise<string | null> {
  const match = COOKIE_TOKEN_RE.exec(value)
  if (!match || secret.length < 32) return null
  const sessionId = match[1]!
  const expected = await hmacHex(secret, 'freestack:view-as:v1:' + sessionId)
  if (expected.length !== match[2]!.length) return null
  let diff = 0
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ match[2]!.charCodeAt(i)
  return diff === 0 ? sessionId : null
}

async function envOwnerLoginHash(env: ViewAsEnvLike): Promise<string> {
  const secret = env.COMMERCE_AUTH_SECRET ?? ''
  const email = typeof env.A7S_OWNER_EMAIL === 'string' ? env.A7S_OWNER_EMAIL.trim().toLowerCase() : ''
  if (secret.length < 32 || !email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return ''
  return hmacHex(secret, 'email:' + email)
}

function isMissingTableError(error: unknown, table: string): boolean {
  return error instanceof Error && new RegExp(`no such table: (?:main\\.)?${table}\\b`).test(error.message)
}

export interface ViewAsSessionLookup {
  readonly present: boolean
  readonly session: ActiveViewAsSession | null
}

/**
 * Validates HMAC + D1 session row + live admin session + current admin.users.view_as capability
 * + target user/account membership & non-deleted status in a single atomic SELECT.
 * Results are memoized per Request object so nested guards and resolveAccount share one round-trip.
 */
const sessionLookupCache = new WeakMap<Request, Promise<ViewAsSessionLookup>>()

export function resolveActiveViewAsSession(request: Request, env: ViewAsEnvLike): Promise<ViewAsSessionLookup> {
  const cached = sessionLookupCache.get(request)
  if (cached) return cached
  const pending = resolveActiveViewAsSessionUncached(request, env)
  sessionLookupCache.set(request, pending)
  return pending
}

async function resolveActiveViewAsSessionUncached(request: Request, env: ViewAsEnvLike): Promise<ViewAsSessionLookup> {
  const cookieValue = getViewAsCookieValue(request, env)
  if (!cookieValue) return { present: false, session: null }
  const db = asDb(env.COMMERCE_DB)
  const secret = typeof env.COMMERCE_AUTH_SECRET === 'string' ? env.COMMERCE_AUTH_SECRET : ''
  if (!db || secret.length < 32) return { present: true, session: null }
  const sessionId = await verifyViewAsCookieValue(cookieValue, secret)
  if (!sessionId) return { present: true, session: null }
  const tokenHash = await sha256Hex(cookieValue)
  const ownerHash = await envOwnerLoginHash(env)
  const hasAccessJwt = Boolean(
    request.headers.get('Cf-Access-Jwt-Assertion') ||
    readCookieValues(request.headers.get('Cookie')).get('CF_Authorization'),
  )

  try {
    const row = await db
      .prepare(
        `SELECT v.id AS sessionId, v.token_hash AS tokenHash, v.admin_actor_id AS adminActorId,
                v.admin_user_id AS adminUserId, v.admin_session_hash AS adminSessionHash,
                v.target_user_id AS targetUserId, v.target_account_id AS targetAccountId,
                v.reason AS reason, v.created_at AS createdAt, v.expires_at AS expiresAt,
                COALESCE(p.display_name, '') AS targetDisplayName,
                COALESCE(tu.email_verified, 0) AS targetEmailVerified,
                a.kind AS targetAccountKind, m.role AS targetRole
           FROM starter_admin_view_as_sessions v
           JOIN starter_users tu ON tu.id = v.target_user_id
           JOIN starter_accounts a ON a.id = v.target_account_id
           JOIN starter_members m ON m.account_id = v.target_account_id AND m.user_id = v.target_user_id
           LEFT JOIN starter_preferences p ON p.user_id = tu.id
           LEFT JOIN starter_user_status tst ON tst.user_id = tu.id
          WHERE v.id = ? AND v.token_hash = ?
            AND v.revoked_at IS NULL
            AND v.expires_at > unixepoch()
            AND tu.login_hash NOT LIKE 'deleted:%'
            AND tu.login_hash NOT LIKE 'merged:%'
            AND tst.deleted_at IS NULL
            AND (
              (v.admin_session_hash IS NOT NULL AND EXISTS (
                SELECT 1 FROM starter_sessions s
                  JOIN starter_users au ON au.id = s.user_id
                  LEFT JOIN starter_user_status ast ON ast.user_id = au.id
                 WHERE s.token_hash = v.admin_session_hash
                   AND s.user_id = v.admin_user_id
                   AND s.expires > unixepoch()
                   AND au.login_hash NOT LIKE 'deleted:%'
                   AND ast.deleted_at IS NULL
                   AND (ast.banned_at IS NULL OR (ast.banned_until IS NOT NULL AND ast.banned_until <= unixepoch()))
              ))
              OR (v.admin_session_hash IS NULL AND v.admin_user_id IS NULL AND ? = 1)
            )
            AND (
              EXISTS (
                SELECT 1 FROM starter_admin_user_roles ur
                  JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
                  JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
                 WHERE ur.user_id = v.admin_user_id
                   AND (rp.permission_code = '*' OR rp.permission_code = 'admin.users.view_as')
              )
              OR (v.admin_user_id IS NOT NULL AND ? <> '' AND EXISTS (
                SELECT 1 FROM starter_users eu
                 WHERE eu.id = v.admin_user_id AND eu.login_hash = ? AND eu.email_verified = 1
              ))
            )
          LIMIT 1`,
      )
      .bind(sessionId, tokenHash, hasAccessJwt ? 1 : 0, ownerHash, ownerHash)
      .first<Record<string, unknown>>()

    if (!row) return { present: true, session: null }
    return {
      present: true,
      session: {
        sessionId: String(row.sessionId),
        tokenHash: String(row.tokenHash),
        adminActorId: String(row.adminActorId),
        adminUserId: row.adminUserId === null ? null : String(row.adminUserId),
        adminSessionHash: row.adminSessionHash === null ? null : String(row.adminSessionHash),
        targetUserId: String(row.targetUserId),
        targetAccountId: String(row.targetAccountId),
        targetDisplayName: typeof row.targetDisplayName === 'string' ? row.targetDisplayName : '',
        targetEmailVerified: Number(row.targetEmailVerified) === 1,
        targetAccountKind: row.targetAccountKind === 'team' ? 'team' : 'personal',
        targetRole: row.targetRole === 'owner' ? 'owner' : 'member',
        reason: String(row.reason ?? ''),
        createdAt: Number(row.createdAt),
        expiresAt: Number(row.expiresAt),
      },
    }
  } catch (error) {
    if (isMissingTableError(error, 'starter_admin_view_as_sessions')) return { present: true, session: null }
    throw error
  }
}

export function viewAsBannerDto(session: ActiveViewAsSession): ViewAsPublicBanner {
  return {
    active: true,
    sessionId: session.sessionId,
    targetUserId: session.targetUserId,
    targetDisplayName: session.targetDisplayName,
    targetAccountId: session.targetAccountId,
    expiresAt: session.expiresAt,
  }
}

function privateViewAsHeaders(active: boolean): Record<string, string> {
  return {
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-A7s-View-As': active ? 'active' : 'inactive',
  }
}

function withViewAsResponseHeaders(
  response: Response,
  extraSetCookies: string[],
  active: boolean,
  cookieName?: string,
): Response {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(privateViewAsHeaders(active))) headers.set(key, value)
  const vary = headers.get('Vary')
  if (!vary) headers.set('Vary', 'Cookie')
  else if (!vary.toLowerCase().includes('cookie')) headers.set('Vary', vary + ', Cookie')
  const existingSetCookies = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers.get('Set-Cookie') ? [headers.get('Set-Cookie')!] : [])
  const alreadyClears = cookieName
    ? existingSetCookies.some(
        cookie =>
          cookie.trimStart().startsWith(`${cookieName}=;`) &&
          /\bMax-Age=0\b/i.test(cookie),
      )
    : false
  if (!alreadyClears) {
    for (const cookie of extraSetCookies) headers.append('Set-Cookie', cookie)
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const writeAuditDedup = new Map<string, number>()

function shouldWriteBlockAudit(key: string, nowMs = Date.now()): boolean {
  for (const [k, expires] of writeAuditDedup) {
    if (expires <= nowMs) writeAuditDedup.delete(k)
  }
  if (writeAuditDedup.size > 5000) writeAuditDedup.clear()
  if (writeAuditDedup.has(key)) return false
  writeAuditDedup.set(key, nowMs + 30_000)
  return true
}

export async function insertViewAsAudit(
  db: D1DatabaseLike,
  input: {
    actor: string
    action: string
    targetType: string
    targetId: string
    detail: Record<string, unknown>
    created?: number
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      input.actor.slice(0, 200),
      input.action,
      input.targetType.slice(0, 60),
      input.targetId.slice(0, 200),
      JSON.stringify(input.detail),
      input.created ?? Math.floor(Date.now() / 1000),
    )
    .run()
}

const guardedRequests = new WeakSet<Request>()

/**
 * Outermost Layer-1 / Layer-2 HTTP guard.
 * - Without View-As cookie: passes straight through with zero DB work.
 * - With View-As cookie: only POST /api/admin/view-as/exit may mutate; every other non-GET/HEAD/OPTIONS
 *   request gets hard 403 view_as_read_only and a 30s-deduplicated view_as_write_blocked audit.
 * - Every GET/HEAD/OPTIONS revalidates the D1 session + admin session + permission; invalid sessions
 *   immediately clear the View-As cookie on the response, and all responses get no-store headers.
 */
export async function withViewAsGuard(
  request: Request,
  env: ViewAsEnvLike,
  next: () => Promise<Response>,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response> {
  if (guardedRequests.has(request)) return next()
  guardedRequests.add(request)

  if (!hasViewAsCookie(request, env)) return next()

  const url = new URL(request.url)
  const method = request.method.toUpperCase()
  const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
  const isExit = method === 'POST' && url.pathname === VIEW_AS_EXIT_PATH

  if (!isSafeMethod && !isExit) {
    const lookup = await resolveActiveViewAsSession(request, env).catch(() => null)
    const dedupId = lookup?.session?.sessionId ?? 'invalid-view-as-session'
    const dedupKey = `${dedupId}:${method}:${url.pathname}`
    if (shouldWriteBlockAudit(dedupKey)) {
      const db = asDb(env.COMMERCE_DB)
      if (db) {
        const auditPromise = insertViewAsAudit(db, {
          actor: lookup?.session?.adminActorId ?? 'view-as',
          action: 'view_as_write_blocked',
          targetType: 'http',
          targetId: `${method} ${url.pathname}`.slice(0, 200),
          detail: {
            method,
            path: url.pathname,
            sessionId: lookup?.session?.sessionId ?? null,
          },
        }).catch(() => {})
        waitUntil?.(auditPromise)
        await auditPromise
      }
    }
    const body = Response.json(
      { error: 'view_as_read_only', message: VIEW_AS_READ_ONLY_MESSAGE },
      {
        status: 403,
        headers: {
          'Cache-Control': 'private, no-store',
          'X-A7s-View-As': lookup?.session ? 'active' : 'inactive',
          ...(lookup?.present && !lookup.session ? { 'Set-Cookie': clearViewAsCookie(env, url) } : {}),
        },
      },
    )
    return body
  }

  const lookup = isExit ? null : await resolveActiveViewAsSession(request, env).catch(() => null)
  const response = await next()
  if (isExit) {
    const headers = new Headers(response.headers)
    headers.set('Cache-Control', 'private, no-store')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }

  const active = Boolean(lookup?.session)
  const clearCookies = !active && lookup?.present ? [clearViewAsCookie(env, url)] : []
  return withViewAsResponseHeaders(response, clearCookies, active, viewAsCookieName(env, url))
}

/**
 * Standalone Layer-1 short-circuit helper: returns a 403 Response when the request carries a
 * View-As cookie and attempts a blocked mutation, or null when the caller should continue normally.
 */
export async function guardViewAsRequest(
  request: Request,
  env: ViewAsEnvLike,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response | null> {
  if (!hasViewAsCookie(request, env)) return null
  const url = new URL(request.url)
  const method = request.method.toUpperCase()
  const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
  if (isSafeMethod || (method === 'POST' && url.pathname === VIEW_AS_EXIT_PATH)) return null

  const lookup = await resolveActiveViewAsSession(request, env).catch(() => null)
  const dedupKey = `${lookup?.session?.sessionId ?? 'invalid-view-as-session'}:${method}:${url.pathname}`
  if (shouldWriteBlockAudit(dedupKey)) {
    const db = asDb(env.COMMERCE_DB)
    if (db) {
      const auditPromise = insertViewAsAudit(db, {
        actor: lookup?.session?.adminActorId ?? 'view-as',
        action: 'view_as_write_blocked',
        targetType: 'http',
        targetId: `${method} ${url.pathname}`.slice(0, 200),
        detail: { method, path: url.pathname, sessionId: lookup?.session?.sessionId ?? null },
      }).catch(() => {})
      waitUntil?.(auditPromise)
      await auditPromise
    }
  }
  return Response.json(
    { error: 'view_as_read_only', message: VIEW_AS_READ_ONLY_MESSAGE },
    { status: 403, headers: { 'Cache-Control': 'private, no-store', 'X-A7s-View-As': 'active' } },
  )
}

/** Defense-in-depth helper callable inside any custom createServerFn write handler. */
export function assertNotViewAsWrite(request: Request, env: ViewAsEnvLike): void {
  if (hasViewAsCookie(request, env)) {
    throw new Error('view_as_read_only')
  }
}

export function injectViewAsBannerIntoHtml(html: string, banner: ViewAsPublicBanner | null): string {
  const payload = JSON.stringify(banner ?? { active: false }).replaceAll('<', '\\u003c')
  const tag = `<script id="__freestack_view_as__" type="application/json">${payload}</script>`
  if (html.includes('id="__freestack_view_as__"')) {
    return html.replace(/<script id="__freestack_view_as__" type="application\/json">[\s\S]*?<\/script>/, tag)
  }
  if (html.includes('</head>')) return html.replace('</head>', tag + '</head>')
  if (html.includes('</body>')) return html.replace('</body>', tag + '</body>')
  return tag + html
}

interface DirectHumanActor {
  readonly actorId: string
  readonly userId: string | null
  readonly sessionHash: string | null
  readonly capabilities: ReadonlySet<string>
  readonly isEnvOwner: boolean
  readonly kind: 'human_owner' | 'human_rbac'
}

async function resolveDirectSessionActor(request: Request, env: ViewAsEnvLike): Promise<DirectHumanActor | null> {
  const db = asDb(env.COMMERCE_DB)
  if (!db) return null
  if (env.DEMO_MODE === 'true' || env.MEDIA_OWNER_MODE === 'true' || env.TEST_PROTECTION === 'true' || env.COMMERCE_LOCAL_PREVIEW === 'true') {
    return null
  }
  if (env.COMMERCE_ORIGIN && env.COMMERCE_ORIGIN !== new URL(request.url).origin) return null
  const cookies = readCookieValues(request.headers.get('Cookie'))
  let rawToken: string | undefined
  for (const name of sessionCookieNames(env, new URL(request.url))) {
    const value = cookies.get(name)
    if (value && /^[a-f0-9]{64}$/.test(value)) {
      rawToken = value
      break
    }
  }
  if (!rawToken) return null
  const sessionHash = await sha256Hex(rawToken)
  try {
    const user = await db
      .prepare(
        `SELECT u.id AS userId, u.login_hash AS loginHash, u.email_verified AS emailVerified
           FROM starter_sessions s
           JOIN starter_users u ON u.id = s.user_id
           LEFT JOIN starter_user_status st ON st.user_id = u.id
          WHERE s.token_hash = ? AND s.expires > unixepoch()
            AND u.login_hash NOT LIKE 'deleted:%'
            AND u.login_hash NOT LIKE 'merged:%'
            AND (st.deleted_at IS NULL)
            AND (st.banned_at IS NULL OR (st.banned_until IS NOT NULL AND st.banned_until <= unixepoch()))
          LIMIT 1`,
      )
      .bind(sessionHash)
      .first<{ userId: string; loginHash: string; emailVerified: number }>()
    if (!user || Number(user.emailVerified) !== 1) return null

    const [permsRes, envHash] = await Promise.all([
      db
        .prepare(
          `SELECT DISTINCT rp.permission_code AS code
             FROM starter_admin_user_roles ur
             JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
             JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
            WHERE ur.user_id = ?`,
        )
        .bind(user.userId)
        .all<{ code: string }>()
        .catch(() => ({ results: [] as Array<{ code: string }> })),
      envOwnerLoginHash(env),
    ])
    const caps = new Set(permsRes.results.map(r => r.code))
    const isEnvOwner = Boolean(envHash && user.loginHash === envHash && env.A7S_ADMIN_AUTH === 'account')
    if (isEnvOwner) {
      return {
        actorId: `owner:${user.userId}`,
        userId: user.userId,
        sessionHash,
        capabilities: new Set(['*']),
        isEnvOwner: true,
        kind: 'human_owner',
      }
    }
    if (!caps.has('*') && !caps.has('admin.access') && !caps.has(VIEW_AS_CAPABILITY)) return null
    return {
      actorId: `rbac:${user.userId}`,
      userId: user.userId,
      sessionHash,
      capabilities: caps,
      isEnvOwner: false,
      kind: 'human_rbac',
    }
  } catch (error) {
    if (isMissingTableError(error, 'starter_sessions')) return null
    throw error
  }
}

function hasCapability(actor: { capabilities: ReadonlySet<string> }, required: string): boolean {
  if (actor.capabilities.has('*') || actor.capabilities.has(required)) return true
  return false
}

function isSameOrigin(request: Request, url: URL): boolean {
  if (request.headers.get('Origin') !== url.origin) return false
  const secFetchSite = request.headers.get('Sec-Fetch-Site')
  return !secFetchSite || secFetchSite === 'same-origin'
}

function viewAsJson(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json', ...extraHeaders },
  })
}

async function readSmallJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const text = await request.text()
    if (!text || text.length > 65536) return {}
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    return null
  } catch {
    return null
  }
}

export interface ViewAsAdminHttpDeps {
  resolvePrincipal?: (request: Request) => Promise<{
    kind: string
    actorId: string
    userId?: string
    capabilities: ReadonlySet<string>
    authMethod?: string
    isEnvOwner?: boolean
  } | null>
  verifyConfirmToken?: (request: Request, actorId: string) => Promise<boolean>
  nowEpoch?: number
  waitUntil?: (promise: Promise<unknown>) => void
}

/**
 * Admin Control Plane endpoints (strictly human-only):
 * - POST /api/admin/view-as/start
 * - POST /api/admin/view-as/exit
 * - GET  /api/admin/view-as/status
 */
export async function handleViewAsAdminHttpRequest(
  request: Request,
  env: ViewAsEnvLike,
  deps: ViewAsAdminHttpDeps = {},
): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  const method = request.method.toUpperCase()

  if (env.OFFICIAL_DEMO === 'true' || env.MEDIA_OWNER_MODE === 'true') {
    return viewAsJson({ error: 'forbidden' }, 403)
  }
  const userStartMatch = /^\/api\/admin\/users\/([^/]+)\/view-as\/start$/.exec(path)
  const isStartEndpoint = path === VIEW_AS_START_PATH || Boolean(userStartMatch)
  if (!isStartEndpoint && path !== VIEW_AS_EXIT_PATH && path !== VIEW_AS_STATUS_PATH) {
    return viewAsJson({ error: 'not_found' }, 404)
  }

  // Agents / MCP Bearer keys are physically rejected on all View-As endpoints.
  if (request.headers.has('Authorization')) {
    return viewAsJson({ error: 'human_only_operation', message: 'View-As requires a human administrator session.' }, 403)
  }

  const db = asDb(env.COMMERCE_DB)
  const secret = typeof env.COMMERCE_AUTH_SECRET === 'string' ? env.COMMERCE_AUTH_SECRET : ''
  if (!db || secret.length < 32) {
    return viewAsJson({ error: 'commerce_unavailable' }, 503)
  }

  const nowSec = deps.nowEpoch ?? Math.floor(Date.now() / 1000)

  if (path === VIEW_AS_STATUS_PATH) {
    if (method !== 'GET' && method !== 'HEAD') {
      return viewAsJson({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
    }
    const actor = await resolveDirectSessionActor(request, env)
    const lookup = await resolveActiveViewAsSession(request, env)
    if (!lookup.session || !actor || !hasCapability(actor, VIEW_AS_CAPABILITY)) {
      const headers: Record<string, string> = {}
      if (lookup.present) headers['Set-Cookie'] = clearViewAsCookie(env, url)
      return viewAsJson({ active: false }, 200, headers)
    }
    return viewAsJson({
      active: true,
      sessionId: lookup.session.sessionId,
      targetUserId: lookup.session.targetUserId,
      targetDisplayName: lookup.session.targetDisplayName,
      targetAccountId: lookup.session.targetAccountId,
      expiresAt: lookup.session.expiresAt,
    })
  }

  if (path === VIEW_AS_EXIT_PATH) {
    if (method !== 'POST') {
      return viewAsJson({ error: 'method_not_allowed' }, 405, { Allow: 'POST' })
    }
    if (!isSameOrigin(request, url)) {
      return viewAsJson({ error: 'forbidden', message: 'Same-origin request required.' }, 403)
    }
    const cookieValue = getViewAsCookieValue(request, env)
    const sessionId = cookieValue ? await verifyViewAsCookieValue(cookieValue, secret) : null
    const actor = await resolveDirectSessionActor(request, env)
    const actorLabel = actor?.actorId ?? 'view-as-holder'
    const tokenHash = cookieValue ? await sha256Hex(cookieValue) : null

    if (sessionId && tokenHash) {
      try {
        const row = await db
          .prepare('SELECT id, admin_actor_id, target_user_id FROM starter_admin_view_as_sessions WHERE token_hash = ? AND id = ? LIMIT 1')
          .bind(tokenHash, sessionId)
          .first<{ id: string; admin_actor_id: string; target_user_id: string }>()
        if (row) {
          await db.batch([
            db
              .prepare(
                `UPDATE starter_admin_view_as_sessions
                    SET revoked_at = COALESCE(revoked_at, unixepoch()),
                        revoked_by = COALESCE(revoked_by, ?),
                        revoke_reason = COALESCE(revoke_reason, 'admin_exit')
                  WHERE token_hash = ? AND revoked_at IS NULL`,
              )
              .bind(actorLabel, tokenHash),
            db
              .prepare(
                `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
                 VALUES (?, ?, 'view_as_ended', 'user', ?, ?, ?)`,
              )
              .bind(
                crypto.randomUUID(),
                actorLabel,
                row.target_user_id,
                JSON.stringify({ sessionId: row.id, reason: 'admin_exit' }),
                nowSec,
              ),
          ])
        }
      } catch {
        // Exit is best-effort on stale/foreign cookies while still clearing the browser cookie.
      }
    }
    return viewAsJson(
      { ok: true },
      200,
      { 'Set-Cookie': clearViewAsCookie(env, url) },
    )
  }

  // POST /api/admin/view-as/start (also aliased at /api/admin/users/:id/view-as/start)
  if (!isStartEndpoint) {
    return viewAsJson({ error: 'not_found' }, 404)
  }
  if (method !== 'POST') {
    return viewAsJson({ error: 'method_not_allowed' }, 405, { Allow: 'POST' })
  }
  if (!isSameOrigin(request, url)) {
    return viewAsJson({ error: 'forbidden', message: 'Same-origin request required.' }, 403)
  }

  // Never start a second View-As while an active View-As cookie is present (exit first).
  if (getViewAsCookieValue(request, env)) {
    return viewAsJson({ error: 'view_as_read_only', message: VIEW_AS_READ_ONLY_MESSAGE }, 403)
  }

  let caller: DirectHumanActor | { actorId: string; userId: string | null; sessionHash: string | null; capabilities: ReadonlySet<string>; kind: string } | null = null
  const direct = await resolveDirectSessionActor(request, env)
  if (direct) {
    caller = direct
  } else if (deps.resolvePrincipal) {
    const principal = await deps.resolvePrincipal(request)
    if (principal && principal.kind !== 'admin_agent') {
      caller = {
        actorId: principal.actorId,
        userId: principal.userId ?? null,
        sessionHash: null,
        capabilities: principal.capabilities,
        kind: principal.kind,
      }
    }
  }
  if (!caller || !hasCapability(caller, VIEW_AS_CAPABILITY)) {
    return viewAsJson({ error: 'forbidden', message: `Missing required capability '${VIEW_AS_CAPABILITY}'` }, 403)
  }

  if (deps.verifyConfirmToken && request.headers.has('X-Owner-Confirm-Token')) {
    const ok = await deps.verifyConfirmToken(request, caller.actorId)
    if (!ok) {
      return viewAsJson({ error: 'confirm_token_required', message: 'Invalid X-Owner-Confirm-Token header.' }, 403)
    }
  }

  const body = await readSmallJson(request)
  if (!body) {
    return viewAsJson({ error: 'invalid_json', message: 'Request body must be a JSON object.' }, 400)
  }
  let aliasTargetId = ''
  if (userStartMatch) {
    try {
      aliasTargetId = decodeURIComponent(userStartMatch[1]!).trim()
    } catch {
      return viewAsJson({ error: 'invalid_target', message: 'Invalid target user ID encoding.' }, 400)
    }
  }
  const targetUserId = [body.targetUserId, body.userId, body.id]
    .map(value => (typeof value === 'string' ? value.trim() : ''))
    .find(value => value.length > 0) || aliasTargetId
  const targetAccountInput = typeof body.targetAccountId === 'string' ? body.targetAccountId.trim() : ''
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''

  if (reason.length < 2 || reason.length > 200 || /[\x00-\x1f\x7f]/.test(reason)) {
    return viewAsJson({ error: 'invalid_reason', message: 'reason must be 2..200 printable characters.' }, 400)
  }
  if (!targetUserId || targetUserId.length > 128) {
    return viewAsJson({ error: 'invalid_target', message: 'targetUserId is required.' }, 400)
  }
  if (caller.userId && targetUserId === caller.userId) {
    return viewAsJson({ error: 'cannot_view_self', message: 'Cannot start View-As on your own user account.' }, 400)
  }

  const target = await db
    .prepare(
      `SELECT u.id AS userId, u.login_hash AS loginHash, u.email_verified AS emailVerified
         FROM starter_users u
         LEFT JOIN starter_user_status st ON st.user_id = u.id
        WHERE u.id = ? AND u.login_hash NOT LIKE 'deleted:%' AND u.login_hash NOT LIKE 'merged:%'
          AND (st.deleted_at IS NULL)
        LIMIT 1`,
    )
    .bind(targetUserId)
    .first<{ userId: string; loginHash: string; emailVerified: number }>()
  if (!target) {
    return viewAsJson({ error: 'user_not_found', message: 'Target user does not exist or has been deleted.' }, 404)
  }

  const ownerHash = await envOwnerLoginHash(env)
  let targetIsIdentityRoot = false
  if (ownerHash) {
    targetIsIdentityRoot = Boolean(
      await db
        .prepare('SELECT 1 AS found FROM starter_identities WHERE user_id = ? AND email_hash = ? LIMIT 1')
        .bind(targetUserId, ownerHash)
        .first<{ found: number }>()
        .catch(() => null),
    )
  }
  if ((ownerHash && target.loginHash === ownerHash) || targetIsIdentityRoot || target.loginHash.startsWith('owner:')) {
    return viewAsJson({ error: 'root_owner_protected', message: 'Root Owner accounts cannot be viewed via View-As.' }, 403)
  }

  // Target permission ceiling: caller cannot view a user whose effective permissions exceed caller's ceiling.
  const targetPermsRes = await db
    .prepare(
      `SELECT DISTINCT rp.permission_code AS code
         FROM starter_admin_user_roles ur
         JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
         JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
        WHERE ur.user_id = ?`,
    )
    .bind(targetUserId)
    .all<{ code: string }>()
    .catch(() => ({ results: [] as Array<{ code: string }> }))
  const targetCaps = new Set(targetPermsRes.results.map(r => r.code))
  if (ownerHash && target.loginHash === ownerHash) targetCaps.add('*')
  if (!caller.capabilities.has('*')) {
    const exceeded: string[] = []
    for (const cap of targetCaps) {
      if (!caller.capabilities.has(cap)) exceeded.push(cap)
    }
    if (exceeded.length > 0) {
      return viewAsJson(
        { error: 'permission_ceiling_exceeded', message: 'Target user permissions exceed caller ceiling.', details: { exceeded } },
        403,
      )
    }
  }

  // Lock to a single chosen targetAccountId belonging to targetUserId.
  const accountRow = targetAccountInput
    ? await db
        .prepare(
          `SELECT a.id AS accountId, a.kind, m.role, COALESCE(p.display_name, '') AS displayName
             FROM starter_accounts a
             JOIN starter_members m ON m.account_id = a.id AND m.user_id = ?
             LEFT JOIN starter_preferences p ON p.user_id = ?
            WHERE a.id = ? LIMIT 1`,
        )
        .bind(targetUserId, targetUserId, targetAccountInput)
        .first<{ accountId: string; kind: string; role: string; displayName: string }>()
    : await db
        .prepare(
          `SELECT a.id AS accountId, a.kind, m.role, COALESCE(p.display_name, '') AS displayName
             FROM starter_accounts a
             JOIN starter_members m ON m.account_id = a.id AND m.user_id = a.personal_user
             LEFT JOIN starter_preferences p ON p.user_id = a.personal_user
            WHERE a.personal_user = ? AND a.kind = 'personal' LIMIT 1`,
        )
        .bind(targetUserId)
        .first<{ accountId: string; kind: string; role: string; displayName: string }>()
  if (!accountRow) {
    return viewAsJson({ error: 'account_not_found', message: 'Target account does not belong to target user.' }, 404)
  }

  const sessionId = crypto.randomUUID().replaceAll('-', '')
  const cookieValue = await buildViewAsCookieValue(sessionId, secret)
  const tokenHash = await sha256Hex(cookieValue)
  let adminSessionHash = caller.sessionHash
  if (!adminSessionHash && deps.resolvePrincipal) {
    const p = await deps.resolvePrincipal(request).catch(() => null)
    if (p?.kind === 'admin_agent') {
      return viewAsJson({ error: 'human_only_operation' }, 403)
    }
    if (p && p.kind !== 'human_owner' && p.kind !== 'human_rbac') {
      return viewAsJson({ error: 'human_only_operation' }, 403)
    }
  }
  if (caller.userId && !adminSessionHash) {
    // Bind caller's current account session hash so admin logout revokes View-As immediately.
    const cookies = readCookieValues(request.headers.get('Cookie'))
    for (const name of sessionCookieNames(env, url)) {
      const raw = cookies.get(name)
      if (raw && /^[a-f0-9]{64}$/.test(raw)) {
        adminSessionHash = await sha256Hex(raw)
        break
      }
    }
  }

  // Require a backing account session so subsequent requests can revalidate the admin principal and logout revokes immediately.
  if (!caller.userId || !adminSessionHash) {
    return viewAsJson({ error: 'session_required', message: 'Active browser account session required to start View-As.' }, 400)
  }
  const adminUserId = caller.userId

  const createdAt = nowSec
  const expiresAt = createdAt + VIEW_AS_TTL_SECONDS

  try {
    await db.batch([
      // Supersede any prior active View-As sessions held by the same admin actor.
      db
        .prepare(
          `UPDATE starter_admin_view_as_sessions
              SET revoked_at = ?, revoked_by = ?, revoke_reason = 'superseded'
            WHERE admin_actor_id = ? AND revoked_at IS NULL`,
        )
        .bind(createdAt, caller.actorId, caller.actorId),
      db
        .prepare(
          `INSERT INTO starter_admin_view_as_sessions(
             id, token_hash, admin_actor_id, admin_user_id, admin_session_hash,
             target_user_id, target_account_id, reason, created_at, expires_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          sessionId,
          tokenHash,
          caller.actorId,
          adminUserId,
          adminSessionHash,
          targetUserId,
          accountRow.accountId,
          reason,
          createdAt,
          expiresAt,
        ),
      db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'view_as_started', 'user', ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          caller.actorId,
          targetUserId,
          JSON.stringify({
            sessionId,
            targetAccountId: accountRow.accountId,
            reason,
            expiresAt,
            ttlSeconds: VIEW_AS_TTL_SECONDS,
          }),
          createdAt,
        ),
    ])
  } catch (error) {
    if (isMissingTableError(error, 'starter_admin_view_as_sessions')) {
      return viewAsJson({ error: 'schema_not_ready', message: 'Migration 0012 has not been applied yet.' }, 503)
    }
    throw error
  }

  return viewAsJson(
    {
      ok: true,
      sessionId,
      targetUserId,
      targetAccountId: accountRow.accountId,
      targetDisplayName: accountRow.displayName,
      expiresAt,
      ttlSeconds: VIEW_AS_TTL_SECONDS,
      redirectTo: '/account',
    },
    200,
    { 'Set-Cookie': formatViewAsCookie(env, url, cookieValue, VIEW_AS_TTL_SECONDS) },
  )
}

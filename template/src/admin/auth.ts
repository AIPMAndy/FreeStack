import type { AdminDatabase, AdminPrincipal } from './control-plane/contracts.ts'

export interface AdminEnv {
  MEDIA_OWNER_MODE?: string
  OFFICIAL_DEMO?: string
  TEST_PROTECTION?: string
  COMMERCE_LOCAL_PREVIEW?: string
  COMMERCE_COOKIE_PREFIX?: string
  A7S_DOMAIN?: string
  A7S_ADMIN_AUTH?: string
  COMMERCE_DB?: unknown
  COMMERCE_AUTH_SECRET?: string
  COMMERCE_MODE?: string
  COMMERCE_ORIGIN?: string
  A7S_ACCESS_TEAM?: string
  A7S_ACCESS_AUD?: string
  A7S_OWNER_EMAIL?: string
  A7S_SITE_ID?: string
  A7S_STATS_API_KEY?: string
  A7S_LIVE_VERIFIED_FROM?: string
  DEMO_MODE?: string
}

function bytes(part: string) {
  return Uint8Array.from(atob(part.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
}

function decode(part: string) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes(part)))
}

type Key = JsonWebKey & { kid: string }
let certificates: { issuer: string; keys: Key[]; until: number } | undefined

async function signingKey(issuer: string, kid: string, get: typeof fetch) {
  if (!certificates || certificates.issuer !== issuer || Date.now() >= certificates.until) {
    const res = await get(issuer + '/cdn-cgi/access/certs', {
      redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return
    const { keys } = await res.json() as { keys: Key[] }
    if (!Array.isArray(keys)) return
    certificates = { issuer, keys, until: Date.now() + 60_000 }
  }
  const key = certificates.keys.find(k => k.kid === kid && k.kty === 'RSA' && (!k.alg || k.alg === 'RS256'))
  if (key) return crypto.subtle.importKey('jwk', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
}

const DEFAULT_STARTER_NAME = 'freestack'
const LEGACY_STARTER_NAMES = new Set(['a7s-builder', 'a7s-starter'])
const SAFE_COOKIE_PREFIX_RE = /^[a-z][a-z0-9_-]{0,23}$/

function sanitizeCookiePrefix(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/g, '')
    .slice(0, 24)
  return SAFE_COOKIE_PREFIX_RE.test(cleaned) ? cleaned : ''
}

function isLocalLoopback(url?: URL | null): boolean {
  if (!url) return false
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

function activeStarterProjectName(): string {
  const globalName = (globalThis as { __FREESTACK_STARTER_NAME__?: unknown }).__FREESTACK_STARTER_NAME__
  return typeof globalName === 'string' && globalName.trim() ? globalName.trim() : DEFAULT_STARTER_NAME
}

export function accountSessionCookieName(env: AdminEnv, url?: URL | null): string {
  const explicit = sanitizeCookiePrefix(env.COMMERCE_COOKIE_PREFIX)
  if (explicit) return `${explicit}_account`
  if (isLocalLoopback(url)) {
    const normalizedName = activeStarterProjectName().toLowerCase()
    if (normalizedName && normalizedName !== DEFAULT_STARTER_NAME && !LEGACY_STARTER_NAMES.has(normalizedName)) {
      const derived = sanitizeCookiePrefix(normalizedName.replace(/-/g, '_'))
      if (derived && derived !== 'starter') return `${derived}_account`
    }
  }
  return 'starter_account'
}

function hasAccountSessionCookie(request: Request, env: AdminEnv): boolean {
  const cookieHeader = request.headers.get('Cookie')
  if (!cookieHeader) return false
  let url: URL | null = null
  try {
    url = new URL(request.url)
  } catch {
    url = null
  }
  const names = new Set(['starter_account', accountSessionCookieName(env, url)])
  if (typeof env.COMMERCE_COOKIE_PREFIX === 'string') {
    const rawPrefix = env.COMMERCE_COOKIE_PREFIX.trim().replace(/[^a-z0-9_-]/gi, '')
    if (rawPrefix) names.add(`${rawPrefix}_account`)
  }
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && names.has(part.slice(0, eq).trim())) return true
  }
  return false
}

// Access protects the two private paths. Outside those paths (e.g. /api/config)
// its cookie may be present without the assertion header. Verify either in full.
export async function isOwner(request: Request, env: AdminEnv, accounts?: unknown, get = fetch) {
  if (env.OFFICIAL_DEMO === 'true') return false
  const { A7S_ACCESS_TEAM: team, A7S_ACCESS_AUD: aud, A7S_OWNER_EMAIL: email, A7S_DOMAIN: domain } = env
  const url = new URL(request.url)
  if (env.A7S_ADMIN_AUTH === 'account') {
    if (env.MEDIA_OWNER_MODE === 'true' || env.COMMERCE_LOCAL_PREVIEW === 'true' || env.TEST_PROTECTION === 'true') return false
    if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) return false
    const isLoopbackHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    const isDomainOrigin = Boolean(domain?.includes('.') && url.origin === 'https://' + domain)
    if (!isLoopbackHttp && !isDomainOrigin) return false
    return accountOwner(request, env, accounts as Accounts | undefined, email)
  }
  if (!domain || url.origin !== 'https://' + domain || !domain.includes('.') ||
      !email || !/^[^@\s]+@[^@\s]+$/.test(email)) return false
  if (env.A7S_ADMIN_AUTH !== 'access' || !team || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(team) ||
      !aud || !/^[\da-f]{64}$/i.test(aud)) return false
  const token = request.headers.get('Cf-Access-Jwt-Assertion') ??
    request.headers.get('Cookie')?.match(/(?:^|;\s*)CF_Authorization=([^;]+)/)?.[1]
  if (!token || token.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false
  try {
    const [header, payload, signature] = token.split('.')
    const { alg, kid } = decode(header)
    const claims = decode(payload)
    const issuer = 'https://' + team + '.cloudflareaccess.com'
    const now = Date.now() / 1000
    if (alg !== 'RS256' || !kid || typeof kid !== 'string' || claims.iss !== issuer ||
        claims.type !== 'app' || !Array.isArray(claims.aud) || !claims.aud.includes(aud) ||
        typeof claims.email !== 'string' || claims.email.toLowerCase() !== email.toLowerCase() ||
        !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
        (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now))) return false
    const key = await signingKey(issuer, kid, get)
    return !!key && await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(signature),
      new TextEncoder().encode(header + '.' + payload)) && claims.exp > Date.now() / 1000
  } catch {
    return false
  }
}

export interface AccountsAuthBridge {
  resolveAccount(request: Request, env: AdminEnv): Promise<{
    source: string
    kind: string
    role: string
    userId?: string
    emailVerified?: boolean
  }>
  reviewAuthorized(db: unknown, env: AdminEnv, context: unknown, reviewer: string): Promise<boolean>
  emailFingerprint?(env: AdminEnv, value: unknown): Promise<string | undefined>
}

type Accounts = AccountsAuthBridge

interface OwnerDb {
  prepare(sql: string): {
    bind(...params: (string | number | null)[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>
    }
  }
}

async function hasUnverifiedEmailColumn(db: OwnerDb, userId: string): Promise<boolean> {
  try {
    const row = await db
      .prepare('SELECT email_verified FROM starter_users WHERE id = ?')
      .bind(userId)
      .first<{ email_verified?: number | boolean | null }>()
    if (!row) return false
    return row.email_verified === 0 || row.email_verified === false
  } catch (error) {
    // Gracefully allow pre-0007 schemas that do not yet have email_verified; fail closed on any other DB error.
    if (/no such column:\s*email_verified/i.test(String(error))) return false
    return true
  }
}

async function resolveVerifiedPersonalSession(
  request: Request,
  env: AdminEnv,
  accounts: Accounts | undefined,
): Promise<{ userId: string; context: Awaited<ReturnType<Accounts['resolveAccount']>> } | null> {
  if (env.DEMO_MODE !== 'false' || !accounts || request.headers.has('Authorization') || !env.COMMERCE_DB ||
      !hasAccountSessionCookie(request, env) ||
      env.COMMERCE_ORIGIN !== new URL(request.url).origin || !['test', 'live'].includes(env.COMMERCE_MODE ?? '') ||
      (env.COMMERCE_AUTH_SECRET?.length ?? 0) < 32) return null
  try {
    const db = env.COMMERCE_DB as OwnerDb
    const binding = await db
      .prepare('SELECT origin, mode FROM starter_environment WHERE slot = ?')
      .bind(1)
      .first<{ origin: string; mode: string }>()
    if (binding?.origin !== env.COMMERCE_ORIGIN || binding?.mode !== env.COMMERCE_MODE) return null
    const context = await accounts.resolveAccount(request, env)
    if (context.source !== 'session' || context.kind !== 'personal' || context.role !== 'owner') return null
    if (context.emailVerified === false) return null
    if (!context.userId || await hasUnverifiedEmailColumn(db, context.userId)) return null
    return { userId: context.userId, context }
  } catch {
    return null
  }
}

async function accountOwner(request: Request, env: AdminEnv, accounts: Accounts | undefined, email: string) {
  const session = await resolveVerifiedPersonalSession(request, env, accounts)
  if (!session || !accounts) return false
  try {
    return await accounts.reviewAuthorized(env.COMMERCE_DB, env, session.context, email) === true
  } catch {
    return false
  }
}

export type AgentPrincipalAuthenticator = (
  request: Request,
  env: AdminEnv,
) => Promise<AdminPrincipal | null>

let agentAuthenticator: AgentPrincipalAuthenticator | null = null

export function registerAdminAgentAuthenticator(fn: AgentPrincipalAuthenticator | null): void {
  agentAuthenticator = fn
}

/**
 * Resolves the authenticated AdminPrincipal across three mutually exclusive channels:
 * 1. `Authorization: Bearer fs_adm_*` -> delegated to the registered admin agent authenticator (NEVER falls back to cookies).
 * 2. Zero-config single-owner mode (`isOwner`: Cloudflare Access RS256 or A7S_OWNER_EMAIL verified account).
 * 3. Multi-admin D1 RBAC (`starter_admin_user_roles` with active role granting `admin.access` or `*`).
 */
const principalCache = new WeakMap<object, WeakMap<Request, Promise<AdminPrincipal | null>>>()

export function resolveAdminPrincipal(
  request: Request,
  env: AdminEnv,
  accounts?: unknown,
  get = fetch,
): Promise<AdminPrincipal | null> {
  if (get !== fetch || !env || typeof env !== 'object') {
    return resolveAdminPrincipalUncached(request, env, accounts, get)
  }
  let byRequest = principalCache.get(env)
  if (!byRequest) {
    byRequest = new WeakMap()
    principalCache.set(env, byRequest)
  }
  const existing = byRequest.get(request)
  if (existing) return existing
  const pending = resolveAdminPrincipalUncached(request, env, accounts, get)
  byRequest.set(request, pending)
  void pending.catch(() => {
    byRequest?.delete(request)
  })
  return pending
}

async function resolveAdminPrincipalUncached(
  request: Request,
  env: AdminEnv,
  accounts?: unknown,
  get = fetch,
): Promise<AdminPrincipal | null> {
  if (env.OFFICIAL_DEMO === 'true') return null

  // Zero-fallback rule: any Authorization header must authenticate strictly as an Agent key.
  if (request.headers.has('Authorization')) {
    if (!agentAuthenticator) return null
    return agentAuthenticator(request, env)
  }

  const acc = accounts as Accounts | undefined

  // Path 1: Zero-config root owner (Access or A7S_OWNER_EMAIL personal session).
  if (env.A7S_ADMIN_AUTH === 'account') {
    if (
      env.MEDIA_OWNER_MODE !== 'true' &&
      env.COMMERCE_LOCAL_PREVIEW !== 'true' &&
      env.TEST_PROTECTION !== 'true' &&
      env.A7S_OWNER_EMAIL
    ) {
      const ownerEmail = env.A7S_OWNER_EMAIL
      const session = await resolveVerifiedPersonalSession(request, env, acc)
      if (session && acc) {
        let allowed = false
        try {
          allowed = (await acc.reviewAuthorized(env.COMMERCE_DB, env, session.context, ownerEmail)) === true
        } catch {
          allowed = false
        }
        if (allowed) {
          return {
            kind: 'human_owner',
            actorId: `owner:${session.userId}`,
            userId: session.userId,
            roles: ['super_admin'],
            capabilities: new Set(['*']),
            authMethod: 'account_session',
            isEnvOwner: true,
          }
        }
      }
    }
  } else if (await isOwner(request, env, acc, get)) {
    return {
      kind: 'human_owner',
      actorId: 'owner:access',
      roles: ['super_admin'],
      capabilities: new Set(['*']),
      authMethod: 'access',
      isEnvOwner: true,
    }
  }

  // Path 2: Multi-admin RBAC via verified personal account session in D1.
  if (env.MEDIA_OWNER_MODE === 'true' || env.COMMERCE_LOCAL_PREVIEW === 'true' || env.TEST_PROTECTION === 'true') {
    return null
  }
  const session = await resolveVerifiedPersonalSession(request, env, acc)
  if (!session || !env.COMMERCE_DB) return null

  const db = env.COMMERCE_DB as AdminDatabase
  try {
    const [rolesRes, permsRes] = await Promise.all([
      db
        .prepare(
          `SELECT DISTINCT r.code
             FROM starter_admin_user_roles ur
             JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
            WHERE ur.user_id = ?`,
        )
        .bind(session.userId)
        .all<{ code: string }>(),
      db
        .prepare(
          `SELECT DISTINCT rp.permission_code AS code
             FROM starter_admin_user_roles ur
             JOIN starter_admin_roles r ON r.id = ur.role_id AND r.status = 'active'
             JOIN starter_admin_role_permissions rp ON rp.role_id = r.id
            WHERE ur.user_id = ?`,
        )
        .bind(session.userId)
        .all<{ code: string }>(),
    ])
    const caps = new Set(permsRes.results.map(r => r.code))
    if (!caps.has('*') && !caps.has('admin.access')) return null
    return {
      kind: 'human_rbac',
      actorId: `rbac:${session.userId}`,
      userId: session.userId,
      roles: rolesRes.results.map(r => r.code),
      capabilities: caps,
      authMethod: 'account_session',
      isEnvOwner: false,
    }
  } catch (error) {
    // Gracefully fail closed on pre-0009 schemas or DB errors.
    if (error instanceof Error && /no such table:\s*(?:main\.)?starter_admin_/i.test(error.message)) {
      return null
    }
    return null
  }
}

const textEncoder = new TextEncoder()

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(message)))
  return Array.from(sig, byte => byte.toString(16).padStart(2, '0')).join('')
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function confirmSecret(env: AdminEnv): string | null {
  const candidate = env.COMMERCE_AUTH_SECRET || (env as Record<string, unknown>).SESSION_SECRET
  if (typeof candidate === 'string' && candidate.length >= 32) return candidate
  return null
}

/**
 * Generates a 30-minute rolling HMAC confirm token compatible with `directory.ts` (`owner-confirm:<actor>:<bucket>`).
 */
export async function issueAdminConfirmToken(
  env: AdminEnv,
  actorId: string,
  bucket = Math.floor(Date.now() / 1000 / 1800),
): Promise<string | null> {
  const secret = confirmSecret(env)
  if (!secret) return null
  return hmacHex(secret, `owner-confirm:${actorId}:${bucket}`)
}

export async function verifyAdminConfirmToken(
  env: AdminEnv,
  actorId: string,
  provided: string | null,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!provided) return false
  const secret = confirmSecret(env)
  if (!secret) return false
  const currentBucket = Math.floor(nowSec / 1800)
  const expectedCurrent = await hmacHex(secret, `owner-confirm:${actorId}:${currentBucket}`)
  if (constantTimeEquals(provided, expectedCurrent)) return true
  const expectedPrev = await hmacHex(secret, `owner-confirm:${actorId}:${currentBucket - 1}`)
  return constantTimeEquals(provided, expectedPrev)
}

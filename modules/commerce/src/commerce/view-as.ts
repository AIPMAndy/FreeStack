import { resolveCookiePrefix } from './cookie-name.ts'
import { bytes, CommerceError, digest, hex, type Database } from './db.ts'
import type { AccountContext, IdentityEnv } from './accounts.ts'

export interface ViewAsBannerContext {
  readonly active: boolean
  readonly sessionId?: string
  readonly targetUserId?: string
  readonly targetDisplayName?: string
  readonly targetAccountId?: string
  readonly expiresAt?: number
}

export interface ResolvedViewAsContext {
  readonly context: AccountContext
  readonly banner: ViewAsBannerContext
}

const textEncoder = new TextEncoder()

function viewAsCookieName(env: IdentityEnv, url?: URL | null): string {
  return `${resolveCookiePrefix(env, url)}_view_as`
}

export function readViewAsCookie(request: Request, env: IdentityEnv): string | null {
  let url: URL | null = null
  try {
    url = new URL(request.url)
  } catch {
    url = null
  }
  const name = viewAsCookieName(env, url)
  const parts = request.headers.get('Cookie')?.split(';').map(p => p.trim()) ?? []
  for (const part of parts) {
    if (part.startsWith(name + '=')) {
      const value = part.slice(name.length + 1)
      return value || null
    }
  }
  return null
}

export function clearViewAsSessionCookie(env: IdentityEnv, url: URL): string {
  const secure = url.protocol === 'https:' ? '; Secure' : ''
  return `${viewAsCookieName(env, url)}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, textEncoder.encode(message)))
}

async function verifyCookieToken(cookieValue: string, secret: string): Promise<string | null> {
  const match = /^v1\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(cookieValue)
  if (!match || secret.length < 32) return null
  const expected = await hmacHex(secret, 'freestack:view-as:v1:' + match[1])
  const provided = match[2]!
  let diff = expected.length ^ provided.length
  for (let i = 0; i < Math.min(expected.length, provided.length); i += 1) {
    diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i)
  }
  return diff === 0 ? match[1]! : null
}

interface ViewAsRow {
  sessionId: string
  tokenHash: string
  targetUserId: string
  targetAccountId: string
  targetDisplayName: string | null
  expiresAt: number
  kind: string
  role: string
}

async function queryActiveViewAsRow(
  db: Database,
  sessionId: string,
  tokenHash: string,
  ownerHash: string,
  hasAccessJwt: boolean,
): Promise<ViewAsRow | null> {
  try {
    const result = await db
      .prepare(
        `SELECT v.id AS sessionId, v.token_hash AS tokenHash,
                v.target_user_id AS targetUserId, v.target_account_id AS targetAccountId,
                v.expires_at AS expiresAt, a.kind AS kind, m.role AS role,
                p.display_name AS targetDisplayName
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
      .all()
    const rows = (result as { results?: ViewAsRow[] }).results
    return rows?.length ? rows[0]! : null
  } catch (error) {
    if (error instanceof Error && /no such table: (?:main\.)?starter_admin_view_as_sessions\b/.test(error.message)) {
      return null
    }
    throw error
  }
}

/**
 * Resolves the View-As AccountContext for customer routes/APIs when a View-As cookie is present.
 * Returns null when no View-As cookie is present (normal session/Bearer resolution continues).
 * Throws 401 view_as_expired when a View-As cookie is present but revoked, expired, demoted, or logged out
 * — never silently falls back to the administrator's own session cookie.
 */
export async function resolveViewAsAccountContext(
  request: Request,
  env: IdentityEnv,
): Promise<ResolvedViewAsContext | null> {
  const cookieValue = readViewAsCookie(request, env)
  if (!cookieValue) return null
  const db = env.COMMERCE_DB
  const secret = env.COMMERCE_AUTH_SECRET ?? ''
  if (!db || secret.length < 32) throw new CommerceError('view_as_expired', 401)

  const sessionId = await verifyCookieToken(cookieValue, secret)
  if (!sessionId) throw new CommerceError('view_as_expired', 401)

  const tokenHash = await digest(cookieValue)
  const ownerEmail = typeof (env as Record<string, unknown>).A7S_OWNER_EMAIL === 'string'
    ? String((env as Record<string, unknown>).A7S_OWNER_EMAIL).trim().toLowerCase()
    : ''
  const ownerHash = ownerEmail && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ownerEmail)
    ? await hmacHex(secret, 'email:' + ownerEmail)
    : ''
  const cookieParts = request.headers.get('Cookie')?.split(';').map(p => p.trim()) ?? []
  const hasAccessJwt = Boolean(
    request.headers.get('Cf-Access-Jwt-Assertion') ||
    cookieParts.some(p => p.startsWith('CF_Authorization=')),
  )

  const row = await queryActiveViewAsRow(db, sessionId, tokenHash, ownerHash, hasAccessJwt)
  if (!row) throw new CommerceError('view_as_expired', 401)

  const context: AccountContext = {
    userId: row.targetUserId,
    accountId: row.targetAccountId,
    scopeVersion: 0,
    kind: row.kind === 'team' ? 'team' : 'personal',
    role: row.role === 'owner' ? 'owner' : 'member',
    credential: row.tokenHash,
    source: 'view_as',
    permission: 'read',
    readOnlyViewAs: true,
  }
  return {
    context,
    banner: {
      active: true,
      sessionId: row.sessionId,
      targetUserId: row.targetUserId,
      targetDisplayName: row.targetDisplayName ?? '',
      targetAccountId: row.targetAccountId,
      expiresAt: row.expiresAt,
    },
  }
}

/**
 * Resolves customer AccountContext when present and also returns optional banner info
 * (used by server.ts SSR context without throwing on invalid cookie — returns banner inactive).
 */
export async function resolveViewAsBanner(request: Request, env: IdentityEnv): Promise<ViewAsBannerContext> {
  try {
    const resolved = await resolveViewAsAccountContext(request, env)
    return resolved?.banner ?? { active: false }
  } catch {
    return { active: false }
  }
}

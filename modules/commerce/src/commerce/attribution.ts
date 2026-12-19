import { assertSafeInitialRole } from '../admin/control-plane/ceiling.ts'
import type { AdminDatabase } from '../admin/control-plane/contracts.ts'
import { ADMIN_SETTING_GROUPS } from '../admin/settings-registry.ts'
import {
  emitAuthAccountDeleted,
  emitAuthEmailVerified,
  emitAuthSessionIssued,
  emitAuthUserCreated,
  registerAuthLifecycleHooks,
} from '../kernel/auth-hooks.ts'
import { createRuntimeConfigStore } from '../kernel/runtime-config.ts'
import { bindKernelAuthHooks } from './auth-lifecycle-dispatch.ts'
import { bytes, hex, mac, now, sql, type Database } from './db.ts'
import type { IdentityEnv } from './accounts.ts'

export const FIRST_TOUCH_COOKIE = 'a7s_first_touch'
const FIRST_TOUCH_TTL_SECONDS = 60 * 60 * 24 * 30

export interface FirstTouchAttribution {
  utmSource: string | null
  utmMedium: string | null
  utmCampaign: string | null
  utmTerm: string | null
  utmContent: string | null
  referrer: string | null
}

function cleanAttr(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  // Strip control chars and cap length; never store PII or raw query credentials.
  const cleaned = trimmed.replace(/[\x00-\x1f\x7f]/g, '').slice(0, maxLen)
  return cleaned || null
}

function cleanReferrerHost(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return `${parsed.origin}${parsed.pathname}`.slice(0, 240)
  } catch {
    return null
  }
}

export function extractFirstTouchFromUrl(url: URL, refererHeader?: string | null): FirstTouchAttribution | null {
  const utmSource = cleanAttr(url.searchParams.get('utm_source'), 120)
  const utmMedium = cleanAttr(url.searchParams.get('utm_medium'), 120)
  const utmCampaign = cleanAttr(url.searchParams.get('utm_campaign'), 160)
  const utmTerm = cleanAttr(url.searchParams.get('utm_term'), 160)
  const utmContent = cleanAttr(url.searchParams.get('utm_content'), 160)
  let referrer = cleanReferrerHost(refererHeader)
  if (referrer?.startsWith(url.origin)) {
    referrer = null
  }
  if (!utmSource && !utmMedium && !utmCampaign && !utmTerm && !utmContent && !referrer) {
    return null
  }
  return { utmSource, utmMedium, utmCampaign, utmTerm, utmContent, referrer }
}

export function serializeFirstTouchCookie(attr: FirstTouchAttribution, isHttps: boolean): string {
  const encoded = encodeURIComponent(
    JSON.stringify({
      s: attr.utmSource,
      m: attr.utmMedium,
      c: attr.utmCampaign,
      t: attr.utmTerm,
      n: attr.utmContent,
      r: attr.referrer,
    }),
  )
  return `${FIRST_TOUCH_COOKIE}=${encoded}; Path=/; Max-Age=${FIRST_TOUCH_TTL_SECONDS}; SameSite=Lax${isHttps ? '; Secure' : ''}`
}

export function readFirstTouchCookie(request: Request): FirstTouchAttribution | null {
  const raw = request.headers
    .get('Cookie')
    ?.split(';')
    .map(part => part.trim())
    .find(part => part.startsWith(`${FIRST_TOUCH_COOKIE}=`))
    ?.slice(FIRST_TOUCH_COOKIE.length + 1)
  if (!raw || raw.length > 2048) return null
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as Record<string, unknown>
    return {
      utmSource: cleanAttr(parsed.s ?? parsed.utmSource, 120),
      utmMedium: cleanAttr(parsed.m ?? parsed.utmMedium, 120),
      utmCampaign: cleanAttr(parsed.c ?? parsed.utmCampaign, 160),
      utmTerm: cleanAttr(parsed.t ?? parsed.utmTerm, 160),
      utmContent: cleanAttr(parsed.n ?? parsed.utmContent, 160),
      referrer: cleanReferrerHost(parsed.r ?? parsed.referrer),
    }
  } catch {
    return null
  }
}

function parseLocale(request: Request): string | null {
  const header = request.headers.get('Accept-Language')
  if (!header) return null
  const primary = header.split(',')[0]?.trim().split(';')[0]?.trim() ?? ''
  return /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(primary) ? primary.toLowerCase().slice(0, 16) : null
}

function parseCountry(request: Request): string | null {
  const raw = request.headers.get('CF-IPCountry')?.trim().toUpperCase() ?? ''
  return /^[A-Z]{2}$/.test(raw) ? raw : null
}

async function hashClientIp(env: IdentityEnv, request: Request): Promise<string | null> {
  const ip = request.headers.get('CF-Connecting-IP')?.trim()
  if (!ip) return null
  const secret = env.COMMERCE_AUTH_SECRET
  if (!secret || secret.length < 32) return null
  return hex(await mac(bytes(secret), `first-touch-ip:${ip}`))
}

function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /no such table:\s*(?:main\.)?starter_/i.test(error.message)
}

/**
 * Persists immutable first-touch attribution for a newly created user (`ON CONFLICT(user_id) DO NOTHING`).
 * Gracefully no-ops on pre-0009 schemas so legacy tests continue passing.
 */
export async function captureUserAttribution(
  db: Database,
  env: IdentityEnv,
  userId: string,
  request?: Request,
): Promise<void> {
  const cookieAttr = request ? readFirstTouchCookie(request) : null
  const urlAttr = request ? extractFirstTouchFromUrl(new URL(request.url), request.headers.get('Referer')) : null
  const attr = cookieAttr ?? urlAttr
  const country = request ? parseCountry(request) : null
  const locale = request ? parseLocale(request) : null
  const ipHash = request ? await hashClientIp(env, request) : null
  const createdAt = now()

  try {
    await sql(
      db,
      `INSERT INTO starter_user_attributions(
         user_id, utm_source, utm_medium, utm_campaign, utm_term, utm_content,
         referrer, country, locale, initial_ip_hash, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO NOTHING`,
      userId,
      attr?.utmSource ?? null,
      attr?.utmMedium ?? null,
      attr?.utmCampaign ?? null,
      attr?.utmTerm ?? null,
      attr?.utmContent ?? null,
      attr?.referrer ?? null,
      country,
      locale,
      ipHash,
      createdAt,
    ).run()
  } catch (error) {
    if (!isMissingTable(error)) throw error
  }
}

/**
 * Optionally binds a newly registered user to a non-privileged `INITIAL_USER_ROLE`.
 * Never auto-promotes any user (including the first registered user) to an admin or privileged role.
 */
export async function assignSafeInitialUserRole(
  db: Database,
  env: IdentityEnv & Record<string, unknown>,
  userId: string,
): Promise<void> {
  try {
    const adminDb = db as unknown as AdminDatabase
    const store = createRuntimeConfigStore({ db: adminDb, env, schema: ADMIN_SETTING_GROUPS })
    const rawRole = (await store.getServerValue('INITIAL_USER_ROLE'))?.trim()
    if (!rawRole) return
    await assertSafeInitialRole(adminDb, rawRole)
    const roleRow = await sql(
      db,
      "SELECT id FROM starter_admin_roles WHERE code = ? AND status = 'active'",
      rawRole,
    ).first<{ id: string }>()
    if (!roleRow) return
    await sql(
      db,
      `INSERT OR IGNORE INTO starter_admin_user_roles(user_id, role_id, granted_by, granted_at)
       VALUES (?, ?, 'system:initial_role', ?)`,
      userId,
      roleRow.id,
      now(),
    ).run()
  } catch (error) {
    if (isMissingTable(error)) return
    // Never break registration if INITIAL_USER_ROLE was misconfigured with a privileged role; simply fail closed (no role).
  }
}

let hooksRegistered = false

export function ensureCommerceAuthHooksRegistered(): void {
  if (hooksRegistered) return
  hooksRegistered = true
  bindKernelAuthHooks({
    emitAuthUserCreated,
    emitAuthSessionIssued,
    emitAuthEmailVerified,
    emitAuthAccountDeleted,
  })
  registerAuthLifecycleHooks({
    id: 'commerce-attribution',
    async onUserCreated({ db, env, userId, request }) {
      const commerceDb = db as unknown as Database
      const identityEnv = env as unknown as IdentityEnv & Record<string, unknown>
      await captureUserAttribution(commerceDb, identityEnv, userId, request)
      await assignSafeInitialUserRole(commerceDb, identityEnv, userId)
    },
  })
}

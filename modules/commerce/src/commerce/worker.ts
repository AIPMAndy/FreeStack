import {
  acceptInvite, confirmEmailVerification, createTeam, deleteSelfAccount, dissolveTeam, inviteMemberWithDelivery,
  listAccounts, listMembers, logout, redeemLogin, removeMember, requestEmailVerification,
  requireCurrentScope, resolveAccount, reviewAuthorized, sendLogin, switchAccount, transferTeamOwnership,
} from './accounts.ts'
import { ensureCommerceRuntimeHooks } from './lifecycle-hooks.ts'
import { deleteUserAvatar, readUserAvatar, uploadUserAvatar } from './avatar.ts'
import {
  applyEvent, backfillChargeReceipts, catalog, checkout, creditLedger, entitlements, mode, portal, providers,
  type Adapters, type BillingEnv,
} from './billing.ts'
import { createOpsNotifyDispatcher } from '../admin/ops-notify.ts'
import { createAdminRuntimeConfigStore } from '../admin/settings-test.ts'
import type { AdminDatabase } from '../admin/control-plane/contracts.ts'
import { candidateSessionCookieNames } from './cookie-name.ts'
import { bytes, CommerceError, digest, hex, mac, now, sql, token, type Database } from './db.ts'
import { getAccountDisputeSummary } from './billing/dispute.ts'
import { clearViewAsSessionCookie, readViewAsCookie, resolveViewAsAccountContext } from './view-as.ts'
import {
  beginGoogle, beginGoogleLink, beginGoogleOneTap, finishGoogle, finishGoogleOneTap, googleEnabled, googleOneTapClientId,
} from './google.ts'
import { mailEnabled } from './mail/index.ts'
import { locale } from './messages.ts'
import { chargeHistory, history } from './order-history.ts'
import {
  changePassword, loginWithPassword, passwordAuthEnabled, registerWithPassword,
  requestPasswordReset, resetPasswordWithToken,
} from './password.ts'
import { adapters } from './providers/index.ts'
import { enforceRateLimit, RATE_LIMITS } from './rate-limit.ts'
import { listAccountRedeemHistory, redeemCodeForAccount, redeemEnabled, type RedeemEnv } from './redeem.ts'
import { resources, type ResourcesEnv } from './resources.ts'
import { readSettings, revokeSession, savePreferences } from './settings.ts'
import { appendUserSupportMessage, createSupportTicket, getUserSupportTicket, listUserSupportTickets } from './support.ts'
import { readTask } from './tasks.ts'
import { turnstilePublicSiteKey, verifyTurnstileToken, type TurnstileEnv } from '../turnstile.ts'

declare const __OFFICIAL_DEMO__: boolean

const headers = {
  'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
}
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...headers, ...extra } })

async function readText(request: Request, max: number) {
  const reader = request.body?.getReader()
  if (!reader) throw new CommerceError('invalid_request')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let length = 0
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return text + decoder.decode()
      length += value.byteLength
      if (length > max) {
        await reader.cancel()
        throw new CommerceError('body_too_large', 413)
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

async function body(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new CommerceError('invalid_request')
  try {
    const value: unknown = JSON.parse(await readText(request, 8192))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch (error) {
    if (error instanceof CommerceError) throw error
  }
  throw new CommerceError('invalid_request')
}

/** Allowlist projection for View-As ticket reads: never expose decrypted or encrypted reply emails. */
function sanitizeTicketForViewAs(ticket: object): Record<string, unknown> {
  const t = ticket as Record<string, unknown>
  return {
    id: t.id,
    userId: t.userId,
    accountId: t.accountId,
    subject: t.subject,
    category: t.category,
    priority: t.priority,
    status: t.status,
    locale: t.locale,
    hasReplyEmail: Boolean(t.hasReplyEmail),
    messageCount: t.messageCount,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    lastReplyAt: t.lastReplyAt ?? null,
  }
}

export function localPreview(request: Request, env: BillingEnv) {
  const url = new URL(request.url)
  return Boolean(import.meta.env?.DEV && env.COMMERCE_LOCAL_PREVIEW === 'true' && mode(env) === 'test' &&
    env.OFFICIAL_DEMO !== 'true' && (typeof __OFFICIAL_DEMO__ === 'undefined' || !__OFFICIAL_DEMO__) &&
    env.COMMERCE_ORIGIN === url.origin && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
}

export function localSimulateAllowed(request: Request, env: BillingEnv) {
  return localPreview(request, env) && env.COMMERCE_LOCAL_SIMULATE === 'true'
}

export async function bindEnvironment(request: Request, env: BillingEnv) {
  const environment = mode(env)
  const origin = new URL(request.url).origin
  const db = env.COMMERCE_DB
  if (!db || !environment || env.COMMERCE_ORIGIN !== origin || (env.COMMERCE_AUTH_SECRET?.length ?? 0) < 32 ||
      (!origin.startsWith('https://') && !(environment === 'test' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)))) {
    throw new CommerceError('commerce_unavailable', 503)
  }
  const row = await sql(db, 'SELECT origin, mode FROM starter_environment WHERE slot = 1').first<{ origin: string; mode: string }>()
  if (row?.origin !== origin || row.mode !== environment) throw new CommerceError('commerce_unavailable', 503)
  return { db, environment }
}

async function reviews(db: Database) {
  const refunds = await sql(db, `SELECT r.provider, r.refund_ref, r.status,
    c.order_id, COALESCE(b.spent, 0) AS spent, COALESCE(l.units, 0) AS reclaimed
    FROM starter_refunds r LEFT JOIN starter_charges c ON c.provider = r.provider AND c.environment = r.environment AND c.payment_ref = r.payment_ref
    LEFT JOIN starter_batch_balance b ON b.id = c.id
    LEFT JOIN starter_credit_ledger l ON l.batch_id = b.id AND l.action = 'reclaim'
    ORDER BY r.created DESC LIMIT 100`).all()
  const usage = await sql(db, `SELECT c.order_id, t.id AS task_id, h.units
    FROM starter_charges c JOIN starter_holds h ON h.batch_id = c.id
    JOIN starter_tasks t ON t.id = h.task_id WHERE c.refunded = 1 AND t.state = 'spent'
    ORDER BY t.completed DESC LIMIT 250`).all()
  const exceptions = await sql(db, `SELECT r.provider, r.event_ref, r.order_id, r.reason, r.created, ped.details
    FROM starter_billing_reviews r
    LEFT JOIN starter_payment_event_details ped
      ON ped.provider = r.provider AND ped.environment = r.environment AND ped.event_ref = r.event_ref
    ORDER BY r.created DESC LIMIT 100`).all()
  return { refunds: refunds.results, usage: usage.results, exceptions: exceptions.results }
}

function hasCandidateSessionCookie(request: Request, env: BillingEnv, url: URL): boolean {
  const cookieHeader = request.headers.get('Cookie')
  if (!cookieHeader) return false
  const names = new Set(candidateSessionCookieNames(env, url))
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && names.has(part.slice(0, eq).trim())) return true
  }
  return false
}

export async function commerce(
  request: Request,
  env: BillingEnv & RedeemEnv & ResourcesEnv & TurnstileEnv,
  makeAdapters: (env: BillingEnv) => Adapters = adapters,
  waitUntil?: (promise: Promise<unknown>) => void,
) {
  ensureCommerceRuntimeHooks()
  try {
    const url = new URL(request.url)
    const rawAction = url.pathname.slice('/api/commerce/'.length)
    const action = rawAction === 'support/tickets' || rawAction.startsWith('support/tickets/')
      ? rawAction.slice('support/'.length)
      : rawAction
    const method = request.method

    // Layer-1 View-As write lock inside the commerce router itself (defense-in-depth even when called directly).
    if (readViewAsCookie(request, env) && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      try {
        if (env.COMMERCE_DB) {
          await sql(
            env.COMMERCE_DB,
            `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
             VALUES (?, 'view-as', 'view_as_write_blocked', 'http', ?, ?, unixepoch())`,
            crypto.randomUUID(),
            `${method} ${url.pathname}`.slice(0, 200),
            JSON.stringify({ method, path: url.pathname }),
          ).run().catch(() => {})
        }
      } catch {
        // Audit failure never blocks the hard 403 response.
      }
      return json(
        { error: 'view_as_read_only', message: 'Write operations are blocked in read-only View-As mode.' },
        403,
        { 'X-A7s-View-As': 'active' },
      )
    }

    if (!['GET', 'POST', 'DELETE'].includes(method) || (method === 'DELETE' && action !== 'profile/avatar')) {
      return json({ error: 'method_not_allowed' }, 405)
    }
    if (env.OFFICIAL_DEMO === 'true' || env.MEDIA_OWNER_MODE === 'true' ||
        (typeof __OFFICIAL_DEMO__ !== 'undefined' && __OFFICIAL_DEMO__)) {
      return action === 'status' && method === 'GET'
        ? json({ status: 'protected_demo' }) : json({ error: 'commerce_unavailable' }, 503)
    }
    if (action === 'status' && method === 'GET') {
      if (env.TEST_PROTECTION === 'true') return json({ status: 'protected_demo' })
      try {
        await bindEnvironment(request, env)
        const turnstileSiteKey = turnstilePublicSiteKey(env)
        const includeSession = url.searchParams.get('session') === '1'
        let signedIn = false
        if (includeSession && hasCandidateSessionCookie(request, env, url)) {
          try {
            await resolveAccount(request, env)
            signedIn = true
          } catch {
            signedIn = false
          }
        }
        return json({
          status: localPreview(request, env) ? 'local' : 'ready',
          ...(includeSession ? { signedIn } : {}),
          ...(googleEnabled(env) ? { canGoogle: true } : {}),
          googleOneTapClientId: googleOneTapClientId(env),
          ...(passwordAuthEnabled(env) ? { canPassword: true } : {}),
          ...(redeemEnabled(env) ? { canRedeem: true } : {}),
          ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
          canEmail: mailEnabled(env),
        })
      } catch {
        return json({ status: 'setup' })
      }
    }
    // Support Chat anti-contamination gate: never mint a customer HMAC during View-As,
    // and respond before session resolution so stale View-As cookies also stay suppressed.
    if (action === 'support-context' && method === 'GET') {
      if (readViewAsCookie(request, env)) {
        return json(
          { signedIn: false, viewingAs: true, widgetSuppressed: true },
          200,
          { 'X-A7s-View-As': 'active' },
        )
      }
      try {
        const ctx = await resolveAccount(request, env)
        if (ctx.source !== 'session') {
          return json({ signedIn: false, viewingAs: false, widgetSuppressed: false })
        }
        const bound = await bindEnvironment(request, env).catch(() => null)
        if (!bound) return json({ signedIn: false, viewingAs: false, widgetSuppressed: false })
        const [u, accessInfo, disputeInfo] = await Promise.all([
          sql(
            bound.db,
            `SELECT u.email_verified AS emailVerified, COALESCE(p.display_name, '') AS displayName,
                    (SELECT o.sku FROM starter_orders o WHERE o.account_id = ? AND o.environment = ? AND o.kind = 'subscription' AND o.status = 'paid' AND COALESCE(o.subscription_status, 'active') NOT IN ('paused', 'ended') ORDER BY o.created DESC LIMIT 1) AS activeSubSku,
                    EXISTS (SELECT 1 FROM starter_orders o WHERE o.account_id = ? AND o.environment = ? AND o.status = 'paid') AS hasPaidOrder
               FROM starter_users u
               LEFT JOIN starter_preferences p ON p.user_id = u.id
              WHERE u.id = ?`,
            ctx.accountId,
            bound.environment,
            ctx.accountId,
            bound.environment,
            ctx.userId,
          ).first<{ emailVerified: number; displayName: string; activeSubSku: string | null; hasPaidOrder: number }>(),
          entitlements(bound.db, ctx).catch(() => ({ units: 0, features: [], subscriptions: [] })),
          getAccountDisputeSummary(bound.db, ctx.accountId, bound.environment).catch(() => ({ frozenDisputeCredits: 0, openDisputes: [] })),
        ])
        const emailVerified = u?.emailVerified === 1
        const envExtra = env as Record<string, unknown>
        const crispSecret = typeof envExtra.CRISP_IDENTITY_SECRET === 'string' ? envExtra.CRISP_IDENTITY_SECRET.trim() : ''
        const tawkSecret = typeof envExtra.TAWK_API_KEY === 'string' ? envExtra.TAWK_API_KEY.trim() : ''
        let crispHmac: string | undefined
        let tawkHmac: string | undefined
        // Only mint identity HMAC for verified users when an optional signing secret is configured; never during View-As.
        if (emailVerified && (crispSecret.length >= 16 || tawkSecret.length >= 16)) {
          const idRow = await sql(bound.db, 'SELECT login_hash FROM starter_users WHERE id = ?', ctx.userId).first<{ login_hash: string }>()
          if (idRow && !idRow.login_hash.startsWith('deleted:')) {
            if (crispSecret.length >= 16) crispHmac = hex(await mac(bytes(crispSecret), ctx.userId))
            if (tawkSecret.length >= 16) tawkHmac = hex(await mac(bytes(tawkSecret), ctx.userId))
          }
        }
        const planTier = u?.activeSubSku || (u?.hasPaidOrder ? 'paid' : 'free')
        const availableCredits = Math.max(0, Number(accessInfo.units ?? 0))
        const hasOpenDispute = disputeInfo.openDisputes.some(d => d.stage !== 'warning')
        const segments = [
          u?.activeSubSku ? 'vip_subscriber' : u?.hasPaidOrder ? 'paid_customer' : 'free_user',
          ctx.kind === 'team' ? 'team_workspace' : 'personal_workspace',
          ...(hasOpenDispute ? ['dispute_frozen'] : []),
          ...(!emailVerified ? ['email_unverified'] : []),
        ]
        return json({
          signedIn: true,
          viewingAs: false,
          widgetSuppressed: false,
          emailVerified,
          displayName: u?.displayName ?? '',
          planTier,
          availableCredits,
          accountKind: ctx.kind,
          user: {
            userId: ctx.userId,
            displayName: u?.displayName ?? '',
            emailVerified,
          },
          ...(crispHmac ? { hmac: crispHmac, crispHmac } : {}),
          ...(tawkHmac ? { tawkHmac } : {}),
          segments,
          attributes: {
            user_id: ctx.userId,
            account_kind: ctx.kind,
            account_role: ctx.role,
            plan_tier: planTier,
            available_credits: availableCredits,
            email_verified: emailVerified,
            ...(hasOpenDispute ? { dispute_status: 'open' } : {}),
          },
        })
      } catch {
        return json({ signedIn: false, viewingAs: false, widgetSuppressed: false })
      }
    }

    if (action === 'session' && method === 'GET') {
      if (readViewAsCookie(request, env)) {
        try {
          const va = await resolveViewAsAccountContext(request, env)
          if (va) return json({ signedIn: false, viewingAs: true, viewAs: va.banner }, 200, { 'X-A7s-View-As': 'active' })
        } catch {
          // Fall through to clearing invalid View-As cookie below.
        }
        return json(
          { signedIn: false, viewingAs: false, viewAs: { active: false } },
          200,
          { 'Set-Cookie': clearViewAsSessionCookie(env, url), 'X-A7s-View-As': 'inactive' },
        )
      }
      try {
        const ctx = await resolveAccount(request, env)
        if (ctx.source === 'session') {
          return json({ signedIn: true, userId: ctx.userId, accountId: ctx.accountId, viewAs: { active: false } })
        }
      } catch {
        // Unauthenticated session probe.
      }
      return json({ signedIn: false, viewAs: { active: false } })
    }

    const { db, environment } = await bindEnvironment(request, env)
    const channels = makeAdapters(env)
    if (action.startsWith('webhooks/') && method === 'POST') {
      const provider = action.slice('webhooks/'.length)
      const adapter = provider ? channels[provider] : undefined
      if (!provider || !adapter) return json({ error: 'provider_unavailable' }, 409)
      const event = await adapter.read(request, await readText(request, 256 * 1024))
      await applyEvent(db, env, provider, environment, event.eventId, event.event, adapter, waitUntil)
      return json({ received: true })
    }
    if ((method === 'POST' || method === 'DELETE') && request.headers.get('origin') !== url.origin) {
      throw new CommerceError('forbidden', 403)
    }
    if (method === 'POST' && (action === 'google/one-tap/start' || action === 'google/one-tap')) {
      if (!googleOneTapClientId(env)) throw new CommerceError('not_found', 404)
      await enforceRateLimit(db, env, request, RATE_LIMITS.googleStart)
      const data = await body(request)
      if (action === 'google/one-tap') return await finishGoogleOneTap(db, env, request, data, headers)
      const start = await beginGoogleOneTap(db, request, env)
      return json({ nonce: start.nonce }, 200, { 'Set-Cookie': start.cookie })
    }
    if (action === 'google' && method === 'POST' && googleEnabled(env)) {
      const start = await beginGoogle(db, env, request, await body(request))
      return json({ url: start.url }, 200, { 'Set-Cookie': start.cookie })
    }
    if (action === 'google/callback' && method === 'GET' && googleEnabled(env)) {
      return await finishGoogle(db, env, request, headers)
    }
    if (action === 'login' && method === 'POST') {
      const data = await body(request)
      const check = await verifyTurnstileToken(request, env, {
        token: data.turnstileToken ?? data['cf-turnstile-response'],
        expectedAction: 'login',
        allowLocalDev: localPreview(request, env),
      })
      if (!check.ok) throw new CommerceError(check.code, 403)
      await sendLogin(db, env, request, data.email, data.language, data.returnTo)
      return json({ accepted: true }, 202)
    }
    if (action === 'local-sign-in' && method === 'POST') {
      if (!localPreview(request, env)) throw new CommerceError('not_found', 404)
      await body(request)
      const login = token()
      await db.batch([
        sql(db, 'DELETE FROM starter_login_links WHERE login_hash = ? AND expires <= ?', 'starter-local-preview-user', now()),
        sql(db, 'INSERT INTO starter_login_links(token_hash, login_hash, expires, consumed_by) VALUES (?, ?, ?, NULL)',
          await digest(login), 'starter-local-preview-user', now() + 60),
      ])
      return json({ signedIn: true }, 200, { 'Set-Cookie': await redeemLogin(db, login, url, request, env) })
    }
    if (action === 'redeem' && method === 'POST') {
      const data = await body(request)
      return json({ signedIn: true }, 200, { 'Set-Cookie': await redeemLogin(db, data.token, url, request, env) })
    }
    // Public email + password authentication endpoints (rate limited inside password.ts; optional Turnstile on sign-up and sign-in)
    if (action === 'auth/password/register' && method === 'POST') {
      const payload = await body(request)
      const check = await verifyTurnstileToken(request, env, {
        token: payload.turnstileToken ?? payload['cf-turnstile-response'],
        expectedAction: 'signup',
        allowLocalDev: localPreview(request, env),
      })
      if (!check.ok) throw new CommerceError(check.code, 403)
      const registration = await registerWithPassword(db, env, request, payload)
      return json(
        {
          signedIn: true,
          emailVerified: registration.emailVerified,
          verificationEmailSent: registration.verificationEmailSent,
          mailConfigured: registration.mailConfigured,
        },
        201,
        { 'Set-Cookie': registration.setCookie },
      )
    }
    if (action === 'auth/password/login' && method === 'POST') {
      const payload = await body(request)
      const check = await verifyTurnstileToken(request, env, {
        token: payload.turnstileToken ?? payload['cf-turnstile-response'],
        expectedAction: 'login',
        allowLocalDev: localPreview(request, env),
      })
      if (!check.ok) throw new CommerceError(check.code, 403)
      const setCookie = await loginWithPassword(db, env, request, payload)
      return json({ signedIn: true }, 200, { 'Set-Cookie': setCookie })
    }
    if (action === 'auth/password/forgot' && method === 'POST') {
      const payload = await body(request)
      const check = await verifyTurnstileToken(request, env, {
        token: payload.turnstileToken ?? payload['cf-turnstile-response'],
        expectedAction: 'forgot',
        allowLocalDev: localPreview(request, env),
      })
      if (!check.ok) throw new CommerceError(check.code, 403)
      await requestPasswordReset(db, env, request, payload)
      return json({ accepted: true }, 202)
    }
    if (action === 'auth/password/reset' && method === 'POST') {
      await resetPasswordWithToken(db, env, request, await body(request))
      return json({ ok: true })
    }

    const context = await resolveAccount(request, env)
    const teams = env.COMMERCE_TEAMS === 'true'

    if (context.source === 'view_as') {
      const va = await resolveViewAsAccountContext(request, env)
      const banner = va?.banner ?? { active: true }
      const viewHeaders = { 'X-A7s-View-As': 'active' }
      const vjson = (payload: unknown, status = 200) => json(payload, status, viewHeaders)
      if (method === 'GET') {
        if (action === 'account') {
          const pref = await sql(db, `SELECT COALESCE(p.display_name, '') AS name, u.email_verified AS emailVerified
            FROM starter_users u LEFT JOIN starter_preferences p ON p.user_id = u.id WHERE u.id = ?`, context.userId)
            .first<{ name: string; emailVerified: number }>().catch(() => null)
          return vjson({
            accountId: context.accountId,
            scopeVersion: context.scopeVersion,
            role: context.role,
            kind: context.kind,
            teams,
            agent: false,
            accounts: [{ id: context.accountId, kind: context.kind, role: context.role }],
            readOnlyViewAs: true,
            viewAs: banner,
            settings: {
              profile: { name: pref?.name ?? '', lowBalance: false, revision: 0 },
              emailVerified: pref?.emailVerified === 1,
              sessions: [],
            },
          })
        }
        if (action === 'dashboard') {
          return vjson({
            ...(await entitlements(db, context)),
            ...(await getAccountDisputeSummary(db, context.accountId, environment)),
            viewAs: banner,
          })
        }
        if (action === 'entitlements') return vjson(await entitlements(db, context))
        if (action === 'credits/ledger') return vjson(await creditLedger(db, context))
        if (action === 'charges') return vjson(await chargeHistory(db, context, environment, url.searchParams.get('id')))
        if (action === 'billing') {
          return vjson({
            orders: (await history(db, context, environment, teams, channels, env)).map(order => ({ ...order, canManage: false })),
            products: catalog(env).products.map(product => ({
              sku: product.sku,
              amount: product.amount,
              currency: product.currency,
              kind: product.kind,
              units: product.units,
              display: product.display,
              interval: product.interval,
              available: false,
            })),
            channels: {},
          })
        }
        if (action === 'tickets') {
          return vjson({ items: (await listUserSupportTickets(db, context)).map(ticket => sanitizeTicketForViewAs(ticket)) })
        }
        if (action.startsWith('tickets/') && !action.endsWith('/messages')) {
          const detail = await getUserSupportTicket(db, context, action.slice('tickets/'.length))
          return vjson({
            ticket: sanitizeTicketForViewAs(detail.ticket),
            messages: detail.messages.map(m => ({ id: m.id, senderRole: m.senderRole, body: m.body, createdAt: m.createdAt })),
          })
        }
        if (action === 'keys') return vjson({ items: [], more: false, viewAsSuppressed: true })
      }
      throw new CommerceError('view_as_read_only', 403)
    }

    const marker = request.headers.get('X-Account-Session')
    const session = context.source === 'session' && (marker || action === 'account')
      ? await digest('account-view:' + context.credential) : undefined
    if (marker && marker !== session) throw new CommerceError('scope_changed', 409)
    if (action === 'account' && method === 'GET') {
      const { accountId, role, kind, scopeVersion, source } = context
      const settings = source === 'session' && url.searchParams.has('settings')
        ? await readSettings(db, context, { environment, teams, adapters: channels, env })
        : undefined
      return json({ accountId, scopeVersion, session, settings, role, kind, teams, agent: env.COMMERCE_AGENT === 'true',
        ...(source === 'session' && env.MEDIA_BUCKET ? { files: true, canAvatar: true } : {}),
        ...(redeemEnabled(env) ? { canRedeem: true } : {}),
        accounts: source === 'session' ? (await listAccounts(db, context, teams)).results : [] })
    }
    if (context.source === 'session' && action === 'dashboard' && method === 'GET') {
      return json({
        ...(await entitlements(db, context)),
        ...(await getAccountDisputeSummary(db, context.accountId, environment)),
      })
    }
    if (context.source !== 'session') throw new CommerceError('forbidden', 403)
    if (action === 'profile/avatar' && method === 'GET') {
      return await readUserAvatar(db, env, context, request)
    }
    requireCurrentScope(request, context)
    if (action === 'entitlements' && method === 'GET') return json(await entitlements(db, context))
    if (action.startsWith('tasks/') && method === 'GET') {
      const task = await readTask(db, context, action.slice('tasks/'.length))
      if (!task) throw new CommerceError('not_found', 404)
      return json({ id: task.id, state: task.state, units: task.units })
    }
    if (action === 'profile/avatar') {
      if (method === 'POST') {
        await enforceRateLimit(db, env, request, RATE_LIMITS.accountMutation, context.userId)
        return json(await uploadUserAvatar(db, env, context, request), 201)
      }
      if (method === 'DELETE') {
        await enforceRateLimit(db, env, request, RATE_LIMITS.accountMutation, context.userId)
        return json(await deleteUserAvatar(db, env, context))
      }
    }
    if (/^(files|keys)(\/|$)/.test(action)) {
      if (method === 'POST' && (action === 'keys' || action === 'keys/revoke')) {
        await enforceRateLimit(db, env, request, RATE_LIMITS.keys, context.accountId)
      }
      return await resources(db, env, context, action, url, method === 'POST' ? await body(request) : undefined, json)
    }
    if (action === 'credits/ledger' && method === 'GET') {
      return json(await creditLedger(db, context))
    }
    if (action === 'redeem-history' && method === 'GET') {
      if (!redeemEnabled(env)) throw new CommerceError('not_found', 404)
      return json({ items: await listAccountRedeemHistory(db, context) })
    }
    if (action === 'charges' && method === 'GET') {
      return json(await chargeHistory(db, context, environment, url.searchParams.get('id')))
    }
    if (action === 'billing' && method === 'GET') {
      const settings = catalog(env)
      const allChannelKeys = Array.from(new Set([...providers, ...Object.keys(channels)]))
      return json({
        orders: await history(db, context, environment, teams, channels, env),
        products: settings.products.map(product => {
          const provider = product.provider ?? settings.defaultProvider
          return { sku: product.sku, amount: product.amount, currency: product.currency, kind: product.kind,
            units: product.units, display: product.display, interval: product.interval,
            available: Boolean(context.role === 'owner' && provider && product.refs[provider] && channels[provider] && channels[provider]?.checkoutEnabled !== false) }
        }),
        channels: Object.fromEntries(allChannelKeys.map(provider => [provider, channels[provider] ? channels[provider]?.checkoutEnabled === false ? 'existing_orders' : 'enabled' : 'disabled'])),
      })
    }
    if (action === 'reviews' && method === 'GET') {
      if (!await reviewAuthorized(db, env, context, env.COMMERCE_REVIEW_OWNER)) throw new CommerceError('forbidden', 403)
      return json(await reviews(db))
    }
    if (action === 'members' && method === 'GET' && teams && context.kind === 'team') {
      return json((await listMembers(db, context)).results)
    }
    if (action === 'tickets' && method === 'GET') {
      return json({ items: await listUserSupportTickets(db, context) })
    }
    if (action.startsWith('tickets/') && !action.endsWith('/messages') && method === 'GET') {
      const ticketId = action.slice('tickets/'.length)
      return json(await getUserSupportTicket(db, context, ticketId))
    }
    if (method !== 'POST') return json({ error: 'not_found' }, 404)
    const data = await body(request)
    if (action === 'tickets') {
      await enforceRateLimit(db, env, request, RATE_LIMITS.accountMutation, context.userId)
      const created = await createSupportTicket(db, env as unknown as BillingEnv & Record<string, unknown>, context, {
        subject: data.subject,
        body: data.body,
        category: data.category,
        priority: data.priority,
        replyEmail: data.replyEmail,
        language: data.language,
      })
      const store = createAdminRuntimeConfigStore(
        env as unknown as Record<string, unknown>,
        (env.COMMERCE_DB ?? null) as AdminDatabase | null,
      )
      const dispatcher = createOpsNotifyDispatcher(store)
      const notifyTask = dispatcher
        .notifyTicketCreated({
          ticketId: created.ticketId,
          subject: typeof data.subject === 'string' ? data.subject.replace(/[\r\n]+/g, ' ').trim().slice(0, 140) : 'Support Ticket',
          category: typeof data.category === 'string' ? data.category : 'other',
          priority: typeof data.priority === 'string' ? data.priority : 'normal',
          origin: env.COMMERCE_ORIGIN,
        })
        .catch(() => {})
      if (waitUntil) waitUntil(notifyTask)
      return json(created, 201)
    }
    if (action.startsWith('tickets/') && action.endsWith('/messages')) {
      await enforceRateLimit(db, env, request, RATE_LIMITS.accountMutation, context.userId)
      const ticketId = action.slice('tickets/'.length, -'/messages'.length)
      return json(await appendUserSupportMessage(db, context, ticketId, data.body), 201)
    }
    switch (action) {
      case 'profile': return json(await savePreferences(db, context, data))
      case 'profile/avatar/delete':
        await enforceRateLimit(db, env, request, RATE_LIMITS.accountMutation, context.userId)
        return json(await deleteUserAvatar(db, env, context))
      case 'charges/receipts':
        await enforceRateLimit(db, env, request, RATE_LIMITS.accountMutation, context.accountId)
        return json(await backfillChargeReceipts(db, env, channels, context, typeof data.orderId === 'string' ? data.orderId : null))
      case 'redeem-code':
        if (!redeemEnabled(env)) throw new CommerceError('not_found', 404)
        await enforceRateLimit(db, env, request, RATE_LIMITS.redeemCode, context.accountId)
        return json(await redeemCodeForAccount(db, env, context, data.code))
      case 'revoke-session': return json(await revokeSession(db, context, data.id))
      case 'logout': return json({ signedIn: false }, 200, { 'Set-Cookie': await logout(db, context, url, env) })
      case 'switch': await switchAccount(db, context, data.accountId, teams); return json({ ok: true })
      case 'checkout':
        await enforceRateLimit(db, env, request, RATE_LIMITS.checkout, context.accountId)
        return json(await checkout(db, env, channels, context, data.sku, data.key, locale(data.language), data.a7sVisitorId ?? data.a7s_visitor_id))
      case 'portal':
        await enforceRateLimit(db, env, request, RATE_LIMITS.portal, context.accountId)
        return json(await portal(db, env, channels, context, data.orderId, data.language))
      case 'auth/password/change':
        await changePassword(db, env, request, context, data)
        return json({ ok: true })
      case 'auth/google/link': {
        await enforceRateLimit(db, env, request, RATE_LIMITS.accountMutation, context.userId)
        const start = await beginGoogleLink(db, env, request, context, data)
        return json({ url: start.url }, 200, { 'Set-Cookie': start.cookie })
      }
      case 'auth/verify-email/request':
      case 'auth/verify-email/resend':
        await enforceRateLimit(db, env, request, RATE_LIMITS.emailVerification, context.userId)
        return json(await requestEmailVerification(db, env, context, data.email, data.purpose === 'bind_google' ? 'bind_google' : 'verify_email', data.language))
      case 'auth/verify-email':
      case 'auth/verify-email/confirm':
        return json(await confirmEmailVerification(db, context, data.token, env))
      case 'account/delete': {
        await enforceRateLimit(db, env, request, RATE_LIMITS.accountMutation, context.userId)
        const cleared = await deleteSelfAccount(db, context, url, data.confirm, env.MEDIA_BUCKET, env)
        return json({ deleted: true }, 200, { 'Set-Cookie': cleared })
      }
      case 'team':
        if (teams) {
          await enforceRateLimit(db, env, request, RATE_LIMITS.teamCreate, context.userId)
          return json({ team: await createTeam(db, context, data.key) })
        }
        break
      case 'team/dissolve':
        if (teams) { await dissolveTeam(db, context); return json({ ok: true }) }
        break
      case 'team/transfer':
        if (teams) { await transferTeamOwnership(db, context, data.member); return json({ ok: true }) }
        break
      case 'invite':
        if (teams) {
          await enforceRateLimit(db, env, request, RATE_LIMITS.teamInvite, context.accountId)
          return json(await inviteMemberWithDelivery(db, env, context, data.email, data.language))
        }
        break
      case 'accept':
        if (teams) {
          const accepted = await acceptInvite(db, context, data.invite)
          return json({ ok: true, accountId: accepted.accountId })
        }
        break
      case 'leave':
        if (teams) { await removeMember(db, context, data.member); return json({ ok: true }) }
        break
    }
    return json({ error: 'not_found' }, 404)
  } catch (error) {
    // Provider exceptions may carry bodies, customer details and credential headers.
    if (error instanceof CommerceError) {
      return json(
        { error: error.code, ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) },
        error.status,
        error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {},
      )
    }
    return json({ error: 'commerce_retry' }, 503)
  }
}

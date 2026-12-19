import { owner, scopeGuard, type AccountContext } from '../accounts.ts'
import { CommerceError, now, sql, token, type Database } from '../db.ts'
import { locales } from '../messages.ts'
import { normalizeA7sVisitorId } from '../providers/http.ts'
import { catalog, checkedRef, mode, paymentProof, secureUrl } from './catalog.ts'
import { getProviderPolicy } from './hooks.ts'
import { assertSubscriptionCheckoutAllowed } from './subscription-guard.ts'
import type { Adapters, BillingEnv, CheckoutLink, Order } from './types.ts'

type CheckoutSnapshot = { language: string; a7sVisitorId?: string }

function encodeCheckoutSnapshot(language: string, a7sVisitorId?: string): string {
  const safeLang = /^[a-z]{2}$/.test(language) ? language : 'en'
  const safeVisitor = normalizeA7sVisitorId(a7sVisitorId) ?? ''
  return `snap:v1:${safeLang}:${safeVisitor}`
}

function parseCheckoutSnapshot(raw: string | null | undefined): CheckoutSnapshot | null {
  if (typeof raw !== 'string' || !raw) return null
  const snapPart = raw.startsWith('lease:') ? raw.slice(raw.indexOf('|') + 1) : raw
  const match = /^snap:v1:([a-z]{2}):([a-f0-9]{32})?$/.exec(snapPart)
  if (!match) return null
  return match[2] ? { language: match[1], a7sVisitorId: match[2] } : { language: match[1] }
}

export async function checkout(db: Database, env: BillingEnv, adapters: Adapters, context: AccountContext,
  sku: unknown, key: unknown, language: string, a7sVisitorId?: unknown) {
  owner(context)
  const environment = mode(env)
  if (!environment || typeof sku !== 'string' || typeof key !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(key)) {
    throw new CommerceError('checkout_unavailable', 503)
  }
  const normalizedVisitorId = normalizeA7sVisitorId(a7sVisitorId)
  const initialSnapshot = encodeCheckoutSnapshot(language, normalizedVisitorId)
  const guard = scopeGuard(context)
  const existing = () => sql(db, `SELECT * FROM starter_orders WHERE account_id = ? AND request_key = ?
    AND ${guard.condition}`, context.accountId, key, ...guard.values).first<Order>()
  let order = await existing()
  if (!order) {
    const settings = catalog(env)
    const product = settings.products.find(product => product.sku === sku)
    const provider = product?.provider ?? settings.defaultProvider
    const reference = provider && product?.refs[provider]
    if (!product || !provider || !reference || !adapters[provider] || adapters[provider]?.checkoutEnabled === false) throw new CommerceError('provider_unavailable', 503)
    if (product.kind === 'subscription') {
      await assertSubscriptionCheckoutAllowed(db, settings.products, context.accountId, environment, product)
    }
    order = await sql(db, `INSERT INTO starter_orders(id, account_id, buyer_id, request_key, provider,
      environment, sku, product_ref, kind, units, feature, minor_amount, currency, allow_discount, created, checkout_lock)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.condition}
      ON CONFLICT(account_id, request_key) DO NOTHING RETURNING *`,
    crypto.randomUUID(), context.accountId, context.userId, key, provider, environment, sku, reference, product.kind,
    product.units, product.feature ?? null, product.amount, product.currency, Number(product.discount === true), now(),
    initialSnapshot, ...guard.values).first<Order>() ?? await existing()
  }
  if (!order) throw new CommerceError('scope_changed', 409)
  if (order.sku !== sku || order.buyer_id !== context.userId) throw new CommerceError('idempotency_conflict', 409)
  const adapter = adapters[order.provider]
  if (!adapter || order.environment !== environment || !['open', 'failed'].includes(order.status)) throw new CommerceError('checkout_unavailable', 409)
  if (order.checkout_url && order.created > now() - 1500) return { order: order.id, url: order.checkout_url }
  if (order.created <= now() - 1500) throw new CommerceError('checkout_expired', 409)
  const locked = parseCheckoutSnapshot(order.checkout_lock) ?? { language, a7sVisitorId: normalizedVisitorId }
  const lockedSnapshot = encodeCheckoutSnapshot(locked.language, locked.a7sVisitorId)
  const lease = `lease:${token()}|${lockedSnapshot}`
  const claim = await sql(db, `UPDATE starter_orders SET checkout_lock = ?, checkout_locked_until = ?
    WHERE id = ? AND (checkout_locked_until IS NULL OR checkout_locked_until <= unixepoch()) AND checkout_ref IS NULL
      AND ${guard.condition} RETURNING id`, lease, now() + 45, order.id, ...guard.values).first()
  if (!claim) throw new CommerceError('checkout_pending', 409)
  try {
    if (order.kind === 'subscription') {
      await assertSubscriptionCheckoutAllowed(db, catalog(env).products, context.accountId, environment,
        { sku: order.sku }, { excludeOrderId: order.id })
    }
    const returnUrl = new URL('/account', env.COMMERCE_ORIGIN)
    returnUrl.searchParams.set('lang', locked.language)
    const binding: CheckoutLink = locked.a7sVisitorId
      ? { id: order.id, proof: await paymentProof(env, order), a7sVisitorId: locked.a7sVisitorId }
      : { id: order.id, proof: await paymentProof(env, order) }
    const result = await adapter.create(order, binding, returnUrl.href, locked.language)
    const url = secureUrl(result.url)
    const updated = await sql(db, `UPDATE starter_orders SET checkout_ref = ?, checkout_url = ?,
      checkout_lock = NULL, checkout_locked_until = NULL WHERE id = ? AND checkout_lock = ? RETURNING id`,
    checkedRef(result.id), url, order.id, lease).first()
    if (!updated || !await existing()) throw new CommerceError('scope_changed', 409)
    return { order: order.id, url }
  } finally {
    await sql(db, 'UPDATE starter_orders SET checkout_lock = ?, checkout_locked_until = NULL WHERE id = ? AND checkout_lock = ?',
      lockedSnapshot, order.id, lease).run()
  }
}

export async function portal(db: Database, env: BillingEnv, adapters: Adapters, context: AccountContext,
  orderId: unknown, language?: unknown) {
  owner(context)
  if (typeof orderId !== 'string') throw new CommerceError('order_missing', 404)
  const guard = scopeGuard(context)
  const order = await sql(db, `SELECT * FROM starter_orders WHERE id = ? AND account_id = ? AND ${guard.condition}`,
    orderId, context.accountId, ...guard.values).first<Order>()
  if (!order?.customer_ref || order.environment !== mode(env)) throw new CommerceError('order_missing', 404)
  const adapter = adapters[order.provider]
  const policy = getProviderPolicy(order.provider, adapter)
  const teams = env.COMMERCE_TEAMS === 'true'
  if (policy.canManagePortal && !(await policy.canManagePortal(db, env, order, teams))) {
    throw new CommerceError('provider_portal_scope', 409)
  }
  if (!adapter) throw new CommerceError('provider_unavailable', 503)
  const returnUrl = new URL('/account', env.COMMERCE_ORIGIN)
  const lang = locales.find(value => value === language)
  if (lang) returnUrl.searchParams.set('lang', lang)
  const url = secureUrl(await adapter.portal(order, returnUrl.href))
  if (!await sql(db, `SELECT 1 WHERE ${guard.condition}`, ...guard.values).first()) throw new CommerceError('scope_changed', 409)
  return { url }
}

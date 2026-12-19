import { isPaymentChannelCheckoutReady } from '../../kernel/payment-channel.ts'
import { bytes, CommerceError, hex, mac, sql, type Database } from '../db.ts'
import type { BillingEnv, Mode, Order, Product, Provider } from './types.ts'

export { isPaymentChannelCheckoutReady }

export const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/
export const providerName = /^[a-z][a-z0-9_-]{1,31}$/
export const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
export const price = (value: unknown): value is number => value === 0 || positive(value)
export const isProvider = (value: unknown): value is Provider =>
  typeof value === 'string' && value !== 'admin' && providerName.test(value)

export function catalog(env: BillingEnv): { defaultProvider?: Provider; products: Product[] } {
  if (!env.COMMERCE_CATALOG) return { products: [] }
  try {
    const parsed = JSON.parse(env.COMMERCE_CATALOG)
    if (parsed.defaultProvider !== undefined && !isProvider(parsed.defaultProvider)) throw new Error()
    if (!Array.isArray(parsed.products) || parsed.products.length > 100) throw new Error()
    const skus = new Set()
    const references = new Set()
    for (const product of parsed.products as Product[]) {
      if (!identifier.test(product.sku) || skus.has(product.sku) ||
          !['pack', 'feature', 'subscription'].includes(product.kind) || !positive(product.amount) ||
          !price(product.units) || !/^[A-Z]{3}$/.test(product.currency) ||
          (product.kind === 'pack' && !product.units) || (product.kind === 'feature' && (!product.feature || product.units)) ||
          (product.feature !== undefined && !identifier.test(product.feature)) ||
          (product.discount !== undefined && typeof product.discount !== 'boolean') ||
          (product.provider !== undefined && !isProvider(product.provider)) || !product.refs) throw new Error()
      if (product.interval !== undefined && (product.kind !== 'subscription' ||
          !['monthly', 'yearly', 'weekly', 'quarterly'].includes(product.interval))) throw new Error()
      if (product.subscriptionGroup !== undefined && (product.kind !== 'subscription' ||
          typeof product.subscriptionGroup !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(product.subscriptionGroup))) throw new Error()
      if (product.display !== undefined) {
        if (!product.display || typeof product.display !== 'object' || Array.isArray(product.display)) throw new Error()
        for (const [language, copy] of Object.entries(product.display)) {
          if (!/^(en|zh|ja|ko|de|fr|es|pt)$/.test(language) || !copy || typeof copy.name !== 'string' ||
              !copy.name.trim() || copy.name.length > 120 ||
              (copy.description !== undefined && (typeof copy.description !== 'string' || copy.description.length > 300))) throw new Error()
        }
      }
      skus.add(product.sku)
      for (const [provider, ref] of Object.entries(product.refs)) {
        const refKey = [provider, ref].join(':')
        if (!isProvider(provider) || typeof ref !== 'string' || !identifier.test(ref) || references.has(refKey)) throw new Error()
        references.add(refKey)
      }
    }
    return parsed
  } catch {
    throw new CommerceError('catalog_invalid', 503)
  }
}

export function mode(env: BillingEnv): Mode | null {
  if (env.MEDIA_OWNER_MODE === 'true' || env.OFFICIAL_DEMO === 'true') return null
  return env.TEST_PROTECTION !== 'true' && env.DEMO_MODE === 'false' && (env.COMMERCE_MODE === 'test' || env.COMMERCE_MODE === 'live')
    ? env.COMMERCE_MODE : null
}

export async function paymentProof(env: BillingEnv, order: Order) {
  if (!env.COMMERCE_AUTH_SECRET || env.COMMERCE_AUTH_SECRET.length < 32) throw new CommerceError('commerce_unavailable', 503)
  const payload = JSON.stringify(['order', env.COMMERCE_ORIGIN, order.id, order.account_id, order.buyer_id, order.provider,
    order.environment, order.product_ref, order.minor_amount, order.currency, order.kind, order.units, order.feature, order.allow_discount])
  return hex(await mac(bytes(env.COMMERCE_AUTH_SECRET), payload))
}

export function secureUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch { /* Provider returned no usable redirect. */ }
  throw new CommerceError('provider_unavailable', 502)
}

export function checkedRef(ref: string) {
  if (!identifier.test(ref)) throw new CommerceError('invalid_provider_response', 502)
  return ref
}


const PROVIDER_RECEIPT_HOSTS: Record<string, readonly string[]> = {
  stripe: ['stripe.com', 'pay.stripe.com', 'invoice.stripe.com', 'receipt.stripe.com', 'dashboard.stripe.com'],
  dodo: ['dodopayments.com'],
  waffo: ['waffo.com', 'waffo.ai'],
}

function hostMatchesAllowed(hostname: string, allowed: readonly string[]): boolean {
  const normalized = hostname.toLowerCase()
  return allowed.some(domain => normalized === domain || normalized.endsWith('.' + domain))
}

/**
 * Validates and normalizes an external payment receipt/invoice URL.
 * Rejects non-HTTPS URLs, embedded credentials, excessively long URLs,
 * and hosts outside the provider allowlist for known built-in providers.
 */
export function secureReceiptUrl(rawUrl: unknown, provider?: string): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) return null
    if (provider && Object.hasOwn(PROVIDER_RECEIPT_HOSTS, provider)) {
      if (!hostMatchesAllowed(parsed.hostname, PROVIDER_RECEIPT_HOSTS[provider])) return null
    }
    return parsed.href
  } catch {
    return null
  }
}

export function validPeriod(starts?: number, expires?: number): starts is number {
  return positive(starts) && positive(expires) && starts < expires && expires - starts <= 2 * 366 * 86400
}

/**
 * Normalizes epoch timestamps from seconds (< 1e11) or milliseconds (>= 1e11) into whole Unix milliseconds.
 * Preserves sub-second ordering across providers (e.g. Waffo ISO timestamps in the same second).
 */
export function normalizeEpochMs(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.abs(value) < 1e11 ? Math.trunc(value) * 1000 : Math.trunc(value)
}

/**
 * Normalizes epoch timestamps from seconds or milliseconds into whole Unix seconds.
 */
export function normalizeEpochSeconds(value: number | null | undefined): number | null {
  const ms = normalizeEpochMs(value)
  return ms === null ? null : Math.floor(ms / 1000)
}

export const NORMALIZED_CHECKED_MS_SQL =
  'CASE WHEN subscription_checked < 100000000000 THEN subscription_checked * 1000 ELSE subscription_checked END'
export const NORMALIZED_PENDING_CREATED_MS_SQL =
  'CASE WHEN created_at < 100000000000 THEN created_at * 1000 ELSE created_at END'

export async function isDeletedPersonalAccount(db: Database, accountId: string): Promise<boolean> {
  try {
    const row = await sql(db, `SELECT a.kind, u.login_hash AS loginHash, st.deleted_at AS deletedAt
      FROM starter_accounts a
      LEFT JOIN starter_users u ON u.id = a.personal_user
      LEFT JOIN starter_user_status st ON st.user_id = a.personal_user
      WHERE a.id = ?`, accountId)
      .first<{ kind: string; loginHash: string | null; deletedAt: number | null }>()
    if (row?.kind !== 'personal') return false
    return row.deletedAt !== null || !row.loginHash || row.loginHash.startsWith('deleted:')
  } catch (error) {
    if (error instanceof Error && /no such table: (main\.)?starter_user_status\b/.test(error.message)) {
      const row = await sql(db, `SELECT a.kind, u.login_hash AS loginHash
        FROM starter_accounts a
        LEFT JOIN starter_users u ON u.id = a.personal_user
        WHERE a.id = ?`, accountId)
        .first<{ kind: string; loginHash: string | null }>()
      return Boolean(row && row.kind === 'personal' && (!row.loginHash || row.loginHash.startsWith('deleted:')))
    }
    throw error
  }
}

import { safeEmbedSetting } from '../kernel/embed-ids.ts'
import {
  createRuntimeConfigStore,
  isProtectedConfigKey,
  isSecretField,
  RuntimeConfigError,
  type AdminConfigEntry,
  type D1DatabaseLike,
  type RuntimeConfigStore,
} from '../kernel/runtime-config.ts'
import { invalidatePublicSiteConfigCache } from '../kernel/public-config.ts'
import { secureOrigin } from '../kernel/url-safety.ts'
import { invalidateEffectiveRuntimeEnvCache } from './runtime-env.ts'
import { invalidateRuntimeThemeCache } from '../kernel/runtime-theme.ts'
import type { SettingGroupSchema, SettingTestSpec } from '../kernel/contracts.ts'
import { assertSafeInitialRole } from './control-plane/ceiling.ts'
import { AdminOperationError, type AdminDatabase, type AdminPrincipal } from './control-plane/contracts.ts'
import type { OpsNotifyChannel } from './control-plane/notify-port.ts'
import { assertSafeOutboundUrl, createOpsNotifyDispatcher } from './ops-notify.ts'
import {
  collectAllSettingFields,
  CUSTOM_KV_KEY_RE,
  resolveEffectiveSettingGroups,
  resolveEffectiveTestSpecs,
} from './settings-registry.ts'

export { resolveEffectiveSettingGroups, resolveEffectiveTestSpecs }

/**
 * Security-critical configuration keys that Admin Agents may NEVER modify even if they are not encrypted secrets
 * (authentication switches, payment gates, catalog pricing, initial role, outbound routing, and host allowlists).
 */
export const AGENT_FORBIDDEN_SETTING_KEYS: ReadonlySet<string> = new Set([
  'A7S_DOMAIN',
  'A7S_SITE_ID',
  'COMMERCE_PASSWORD_AUTH',
  'COMMERCE_GOOGLE_ID',
  'COMMERCE_GOOGLE_ONE_TAP',
  'COMMERCE_TEAMS',
  'COMMERCE_AGENT',
  'INITIAL_USER_ROLE',
  'TURNSTILE_SITE_KEY',
  'EMAIL_ALIAS_NORMALIZATION_ENABLED',
  'AUTH_BLOCKED_EMAIL_DOMAINS',
  'SIGNUP_BONUS_ENABLED',
  'SIGNUP_BONUS_CREDITS',
  'SIGNUP_BONUS_EXPIRY_DAYS',
  'SIGNUP_BONUS_DAILY_CAP',
  'WAFFO_ENABLED',
  'WAFFO_KEEP_EXISTING',
  'WAFFO_MERCHANT_ID',
  'WAFFO_STORE_ID',
  'DODO_ENABLED',
  'DODO_KEEP_EXISTING',
  'DODO_BUSINESS_ID',
  'STRIPE_ENABLED',
  'STRIPE_KEEP_EXISTING',
  'COMMERCE_REDEEM_ENABLED',
  'COMMERCE_CATALOG',
  'COMMERCE_MAIL_PROVIDER',
  'COMMERCE_EMAIL_FROM',
  'COMMERCE_CF_EMAIL_ACCOUNT_ID',
  'COMMERCE_CF_EMAIL_API_TOKEN',
  'CRISP_IDENTITY_SECRET',
  'TAWK_API_KEY',
  'MEDIA_LIVE',
  'MEDIA_TEXT_PROVIDER',
  'MEDIA_OUTPUT_HOSTS',
  'OPS_NOTIFY_ENABLED',
  'OPS_NOTIFY_TELEGRAM_CHAT_ID',
  'OPS_NOTIFY_FEISHU_WEBHOOK_URL',
  'OPS_NOTIFY_WECOM_WEBHOOK_URL',
  'OPS_NOTIFY_DISCORD_WEBHOOK_URL',
  'OPS_NOTIFY_WEBHOOK_URL',
  'OPS_NOTIFY_ON_PAYMENT',
  'OPS_NOTIFY_ON_REFUND',
  'OPS_NOTIFY_ON_REVIEW',
  'OPS_NOTIFY_ON_TICKET',
  'OPS_NOTIFY_ON_APPROVAL',
  'OPS_NOTIFY_ON_WAITLIST',
])

export const OWNER_ONLY_PAYMENT_SETTING_KEYS: ReadonlySet<string> = new Set([
  'WAFFO_MERCHANT_ID',
  'WAFFO_STORE_ID',
  'WAFFO_PRIVATE_KEY',
  'WAFFO_WEBHOOK_PUBLIC_KEY',
  'DODO_BUSINESS_ID',
  'DODO_API_KEY',
  'DODO_WEBHOOK_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
])

let catalogValidator: ((catalogJson: string) => void) | null = null

export function registerSettingsCatalogValidator(validator: ((catalogJson: string) => void) | null): void {
  catalogValidator = validator
}

function pemOrBase64ToDer(raw: string, expectedPemLabel: string): Uint8Array<ArrayBuffer> {
  const trimmed = raw.trim()
  let b64 = trimmed
  if (trimmed.includes('-----BEGIN')) {
    if (!trimmed.includes(`-----BEGIN ${expectedPemLabel}-----`)) {
      throw new Error(`Expected PEM block labeled ${expectedPemLabel}.`)
    }
    b64 = trimmed.replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '')
  } else {
    b64 = trimmed.replace(/\s+/g, '')
  }
  const binary = atob(b64)
  const out = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

async function verifyRsaKeyImport(
  rawKey: string,
  format: 'pkcs8' | 'spki',
  usages: KeyUsage[],
): Promise<boolean> {
  try {
    const der = pemOrBase64ToDer(rawKey, format === 'pkcs8' ? 'PRIVATE KEY' : 'PUBLIC KEY')
    if (der.byteLength < 64) return false
    await crypto.subtle.importKey(
      format,
      der,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      usages,
    )
    return true
  } catch {
    return false
  }
}

export interface SettingsSnapshot {
  readonly canPersist: boolean
  readonly hasMasterSecret: boolean
  readonly groups: readonly SettingGroupSchema[]
  readonly testSpecs: readonly SettingTestSpec[]
  readonly values: Record<string, AdminConfigEntry>
  readonly customKv: Record<string, string>
  readonly corruptedKeys: readonly string[]
  readonly ownerOnlyKeys: readonly string[]
  readonly infraStatus: {
    readonly d1Connected: boolean
    readonly r2Connected: boolean
    readonly cloudflareMailBinding: boolean
    readonly turnstileSecretConfigured: boolean
  }
}

export interface SettingTestResult {
  readonly ok: boolean
  readonly testId: string
  readonly latencyMs: number
  readonly summary: string
  readonly details?: Record<string, string | number | boolean | null>
}

export function createAdminRuntimeConfigStore(
  env: Record<string, unknown>,
  db: D1DatabaseLike | null | undefined,
  extraGroups: readonly SettingGroupSchema[] = [],
): RuntimeConfigStore {
  const groups = resolveEffectiveSettingGroups(extraGroups)
  return createRuntimeConfigStore({
    db: db ?? null,
    env,
    schema: groups,
  })
}

export async function readAdminSettingsSnapshot(
  env: Record<string, unknown>,
  db: AdminDatabase | null,
): Promise<SettingsSnapshot> {
  const groups = resolveEffectiveSettingGroups()
  const testSpecs = resolveEffectiveTestSpecs()
  const store = createAdminRuntimeConfigStore(env, db)
  const values = await store.getAdminConfig()
  const customKv: Record<string, string> = {}

  if (db) {
    try {
      const { results } = await db
        .prepare("SELECT key, value FROM starter_runtime_config WHERE key LIKE 'custom.%' AND encrypted = 0 ORDER BY key ASC")
        .bind()
        .all<{ key: string; value: string }>()
      for (const row of results) {
        if (CUSTOM_KV_KEY_RE.test(row.key)) {
          customKv[row.key] = row.value
        }
      }
    } catch {
      // Gracefully degrade if table does not exist yet on base sites.
    }
  }

  const master = typeof env.RUNTIME_CONFIG_MASTER_KEY === 'string' ? env.RUNTIME_CONFIG_MASTER_KEY : ''
  return {
    canPersist: Boolean(db),
    hasMasterSecret: master.length >= 32,
    groups,
    testSpecs,
    values,
    customKv,
    corruptedKeys: Object.entries(values).filter(([, entry]) => entry.corrupted === true).map(([key]) => key),
    ownerOnlyKeys: [...OWNER_ONLY_PAYMENT_SETTING_KEYS],
    infraStatus: {
      d1Connected: Boolean(db),
      r2Connected: Boolean(env.MEDIA_BUCKET),
      cloudflareMailBinding: Boolean(env.COMMERCE_EMAIL),
      turnstileSecretConfigured: typeof env.TURNSTILE_SECRET_KEY === 'string' && env.TURNSTILE_SECRET_KEY.length > 0,
    },
  }
}

/**
 * Checks whether a settings patch touches any secret field, URL endpoint, endpoint-bound key,
 * or security-critical control key (auth, payments, catalog, mail, media hosts, initial role, ops routing).
 * Security invariant: any Agent attempting to mutate these keys is elevated to `human_only`.
 */
export function patchTouchesSensitiveKeys(patch: Record<string, string | null | undefined>): string[] {
  const fields = collectAllSettingFields(resolveEffectiveSettingGroups())
  const touched: string[] = []
  for (const key of Object.keys(patch)) {
    if (AGENT_FORBIDDEN_SETTING_KEYS.has(key)) {
      touched.push(key)
      continue
    }
    const field = fields.get(key)
    if (!field) continue
    if (
      isSecretField(field) ||
      field.type === 'url' ||
      (field.endpointSecretKeys && field.endpointSecretKeys.length > 0)
    ) {
      touched.push(key)
    }
  }
  return touched
}

export async function updateAdminSettings(
  env: Record<string, unknown>,
  db: AdminDatabase | null,
  principal: AdminPrincipal,
  patch: Record<string, string | null | undefined>,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ updatedKeys: string[]; auditId?: string; propagationTtlSeconds: number }> {
  if (!db) {
    throw new AdminOperationError(
      'config_db_unavailable',
      'Connect a D1 database (COMMERCE_DB) to persist dynamic settings.',
      503,
    )
  }

  const sensitiveTouched = patchTouchesSensitiveKeys(patch)
  if (principal.kind === 'admin_agent' && sensitiveTouched.length > 0) {
    throw new AdminOperationError(
      'human_only_operation',
      'Secret and endpoint URL settings can only be modified by a human administrator.',
      403,
      { keys: sensitiveTouched },
    )
  }

  const standardPatch: Record<string, string | null | undefined> = {}
  const customPatch: Record<string, string | null | undefined> = {}

  for (const [key, raw] of Object.entries(patch)) {
    if (isProtectedConfigKey(key)) {
      throw new AdminOperationError(
        'protected_config_key',
        `Configuration key "${key}" is infrastructure-protected and cannot be modified at runtime.`,
        403,
      )
    }
    if (key.startsWith('custom.')) {
      if (!CUSTOM_KV_KEY_RE.test(key)) {
        throw new AdminOperationError('invalid_custom_key', `Invalid custom KV key "${key}".`, 400)
      }
      customPatch[key] = raw
    } else {
      standardPatch[key] = raw
    }
  }

  const touchesMerchantKeys = Object.keys(standardPatch).some(key => OWNER_ONLY_PAYMENT_SETTING_KEYS.has(key))
  if (
    touchesMerchantKeys &&
    !(principal.kind === 'human_owner' && (principal.isEnvOwner || (principal as { isRootOwner?: boolean }).isRootOwner === true))
  ) {
    throw new AdminOperationError(
      'owner_required',
      'Only the root owner can modify merchant identity and payment credential settings.',
      403,
    )
  }

  // Dual-layer privilege escalation guard for INITIAL_USER_ROLE
  if (Object.hasOwn(standardPatch, 'INITIAL_USER_ROLE')) {
    const nextRole = standardPatch.INITIAL_USER_ROLE
    if (typeof nextRole === 'string' && nextRole.trim()) {
      await assertSafeInitialRole(db, nextRole.trim())
    }
  }

  // Validate embed allowlist settings before persistence
  const embedChecks: readonly [string, 'a7s_site_key' | 'ga4' | 'crisp' | 'tawk'][] = [
    ['A7S_SITE_KEY', 'a7s_site_key'],
    ['GA4_MEASUREMENT_ID', 'ga4'],
    ['CRISP_WEBSITE_ID', 'crisp'],
    ['TAWK_PROPERTY_ID', 'tawk'],
  ]
  for (const [fieldKey, kind] of embedChecks) {
    const incoming = standardPatch[fieldKey]
    if (typeof incoming === 'string' && incoming.trim() !== '') {
      if (!safeEmbedSetting(kind, incoming)) {
        throw new AdminOperationError(
          'invalid_embed_id',
          `Invalid format for ${fieldKey}.`,
          400,
          { field: fieldKey },
        )
      }
    }
  }

  if (typeof standardPatch.COMMERCE_CF_EMAIL_ACCOUNT_ID === 'string' && standardPatch.COMMERCE_CF_EMAIL_ACCOUNT_ID.trim() !== '') {
    if (!/^[a-f0-9]{32}$/i.test(standardPatch.COMMERCE_CF_EMAIL_ACCOUNT_ID.trim())) {
      throw new AdminOperationError(
        'invalid_cf_account_id',
        'COMMERCE_CF_EMAIL_ACCOUNT_ID must be a 32-character hexadecimal Cloudflare Account ID.',
        400,
        { field: 'COMMERCE_CF_EMAIL_ACCOUNT_ID' },
      )
    }
  }

  // Validate all `type: 'url'` fields at persistence time (enforce HTTPS and block SSRF/private hosts)
  const effectiveFields = collectAllSettingFields(resolveEffectiveSettingGroups())
  for (const [key, raw] of Object.entries(standardPatch)) {
    if (typeof raw !== 'string' || raw.trim() === '') continue
    const field = effectiveFields.get(key)
    if (field?.type === 'url') {
      try {
        assertSafeOutboundUrl(raw.trim(), key)
        if ((key === 'BF16_BASE_URL' || key === 'EVOLINK_BASE_URL') && !secureOrigin(raw.trim())) {
          throw new Error(`${key} must be a root HTTPS origin without a path (for example https://api.bf16.ai).`)
        }
      } catch (error) {
        throw new AdminOperationError(
          'invalid_url',
          error instanceof Error ? error.message : `${key} must be a valid public HTTPS URL.`,
          400,
          { field: key },
        )
      }
    }
  }

  const store = createAdminRuntimeConfigStore(env, db)

  // Validate COMMERCE_CATALOG with the canonical billing schema validator when available
  if (typeof standardPatch.COMMERCE_CATALOG === 'string' && standardPatch.COMMERCE_CATALOG.trim() !== '') {
    try {
      if (catalogValidator) {
        catalogValidator(standardPatch.COMMERCE_CATALOG)
      } else {
        const parsed = JSON.parse(standardPatch.COMMERCE_CATALOG) as { products?: unknown }
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.products)) throw new Error('products array required')
      }
    } catch {
      throw new AdminOperationError('invalid_catalog_json', 'COMMERCE_CATALOG failed catalog schema validation.', 400)
    }
  }

  // Validate payment credential environment consistency when a gateway is enabled
  if (Object.keys(standardPatch).length > 0) {
    const merged = await store.withOverrides(standardPatch)
    const commerceMode = env.COMMERCE_MODE === 'live' || env.COMMERCE_MODE === 'test' ? env.COMMERCE_MODE : undefined
    if (merged.STRIPE_ENABLED === 'true') {
      const key = merged.STRIPE_SECRET_KEY?.trim() ?? ''
      const expectedPrefix = commerceMode === 'live' ? 'sk_live_' : commerceMode === 'test' ? 'sk_test_' : null
      if (!key.startsWith('sk_test_') && !key.startsWith('sk_live_')) {
        throw new AdminOperationError('payment_key_invalid', 'STRIPE_SECRET_KEY must start with sk_test_ or sk_live_.', 400)
      }
      if (expectedPrefix && !key.startsWith(expectedPrefix)) {
        throw new AdminOperationError('payment_mode_mismatch', `STRIPE_SECRET_KEY does not match COMMERCE_MODE (${commerceMode}).`, 400)
      }
    }
    if (merged.DODO_ENABLED === 'true') {
      const key = merged.DODO_API_KEY?.trim() ?? ''
      if (!key) {
        throw new AdminOperationError('payment_key_invalid', 'DODO_API_KEY is required when Dodo checkout is enabled.', 400)
      }
      if (commerceMode === 'live' && /^(?:dodo_)?test_/i.test(key)) {
        throw new AdminOperationError('payment_mode_mismatch', 'DODO_API_KEY is a test key but COMMERCE_MODE is live.', 400)
      }
      if (commerceMode === 'test' && /^(?:dodo_)?live_/i.test(key)) {
        throw new AdminOperationError('payment_mode_mismatch', 'DODO_API_KEY is a live key but COMMERCE_MODE is test.', 400)
      }
    }
  }

  const updatedKeys: string[] = []
  if (Object.keys(standardPatch).length > 0) {
    try {
      const res = await store.update(standardPatch, principal.actorId)
      updatedKeys.push(...res.updatedKeys)
    } catch (error) {
      if (error instanceof RuntimeConfigError) {
        throw new AdminOperationError(error.code, error.message, error.status)
      }
      throw error
    }
  }

  const customStatements = []
  for (const [key, raw] of Object.entries(customPatch)) {
    if (raw === null || raw === '') {
      customStatements.push(db.prepare('DELETE FROM starter_runtime_config WHERE key = ?').bind(key))
      updatedKeys.push(key)
    } else if (typeof raw === 'string') {
      if (raw.length > 4096) {
        throw new AdminOperationError('value_too_large', `Custom key "${key}" exceeds 4096 characters.`, 400)
      }
      customStatements.push(
        db
          .prepare(
            `INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by)
             VALUES (?, ?, 0, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
          )
          .bind(key, raw, nowSec, principal.actorId),
      )
      updatedKeys.push(key)
    }
  }
  if (customStatements.length > 0) {
    await db.batch(customStatements)
  }

  // Immediately invalidate SSR runtime theme and public site config caches when settings change
  if (updatedKeys.includes('THEME_PRESET') || updatedKeys.includes('THEME_MODE')) {
    invalidateRuntimeThemeCache(db)
  }
  if (updatedKeys.length > 0) {
    invalidatePublicSiteConfigCache(db)
    invalidateEffectiveRuntimeEnvCache(db)
  }

  let auditId: string | undefined
  if (updatedKeys.length > 0) {
    auditId = crypto.randomUUID()
    try {
      await db
        .prepare(
          `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
           VALUES (?, ?, 'settings_update', 'settings', 'runtime_config', ?, ?)`,
        )
        .bind(auditId, principal.actorId, JSON.stringify({ updatedKeys }), nowSec)
        .run()
    } catch {
      // Optional audit table may not exist on standalone non-commerce D1 setups.
    }
  }

  return { updatedKeys, auditId, propagationTtlSeconds: 20 }
}

/**
 * Executes live connectivity tests using unsaved `configOverrides` safely merged in memory.
 * Never persists overrides to D1 and enforces `PROTECTED_CONFIG_KEYS` + `assertEndpointSecretsResupplied`.
 */
export async function runAdminSettingTest(
  env: Record<string, unknown>,
  db: AdminDatabase | null,
  input: {
    testId: string
    params?: Record<string, string>
    configOverrides?: Record<string, string | null | undefined>
  },
  fetcher: typeof fetch = fetch,
): Promise<SettingTestResult> {
  const started = Date.now()
  const store = createAdminRuntimeConfigStore(env, db)
  let merged: Record<string, string | undefined>
  try {
    merged = await store.withOverrides(input.configOverrides ?? {})
  } catch (error) {
    if (error instanceof RuntimeConfigError) {
      throw new AdminOperationError(error.code, error.message, error.status)
    }
    throw error
  }

  const params = input.params ?? {}

  if (input.testId === 'test.a7s') {
    const apiKey = merged.A7S_STATS_API_KEY?.trim()
    const siteId = merged.A7S_SITE_ID?.trim()
    const domain = merged.A7S_DOMAIN?.trim().toLowerCase()
    if (!apiKey || !siteId || !domain) {
      return {
        ok: false,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: 'Provide A7S_DOMAIN, A7S_SITE_ID, and A7S_STATS_API_KEY to test A7s Analytics.',
      }
    }
    try {
      const res = await fetcher('https://a7s.ai/api/sites', {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      })
      if (!res.ok) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: `A7s Analytics returned HTTP ${res.status}. Check API key scope.`,
        }
      }
      const body = (await res.json()) as { data?: Array<{ id?: string; domain?: string; timezone?: string }> }
      const matched = (body.data ?? []).find(
        site => site.id === siteId && typeof site.domain === 'string' && site.domain.toLowerCase() === domain,
      )
      if (!matched) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: 'API key is valid, but no site matched both A7S_SITE_ID and A7S_DOMAIN.',
        }
      }
      return {
        ok: true,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: `Verified A7s site ownership for ${domain}.`,
        details: { timezone: matched.timezone ?? 'UTC' },
      }
    } catch (error) {
      return {
        ok: false,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: error instanceof Error ? error.message : 'A7s Analytics request failed.',
      }
    }
  }

  if (input.testId === 'test.google_oidc') {
    const clientId = merged.COMMERCE_GOOGLE_ID?.trim()
    if (!clientId?.endsWith('.apps.googleusercontent.com')) {
      return {
        ok: false,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: 'Google Client ID must end with .apps.googleusercontent.com.',
      }
    }
    try {
      const res = await fetcher('https://accounts.google.com/.well-known/openid-configuration', {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      })
      return {
        ok: res.ok,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: res.ok
          ? 'Google OIDC discovery endpoint reachable and Client ID format valid.'
          : `Google OIDC discovery returned HTTP ${res.status}.`,
      }
    } catch (error) {
      return {
        ok: false,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: error instanceof Error ? error.message : 'Google OIDC discovery failed.',
      }
    }
  }

  if (input.testId === 'test.payments') {
    const provider = params.provider || 'waffo'
    const commerceMode = merged.COMMERCE_MODE === 'live' || merged.COMMERCE_MODE === 'test'
      ? merged.COMMERCE_MODE
      : (env.COMMERCE_MODE === 'live' || env.COMMERCE_MODE === 'test' ? env.COMMERCE_MODE : undefined)
    if (provider === 'stripe') {
      const key = merged.STRIPE_SECRET_KEY?.trim()
      if (!key || (!key.startsWith('sk_test_') && !key.startsWith('sk_live_'))) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: 'Provide a valid Stripe secret key (sk_test_... or sk_live_...).',
        }
      }
      if ((commerceMode === 'test' && !key.startsWith('sk_test_')) || (commerceMode === 'live' && !key.startsWith('sk_live_'))) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: `Stripe key environment does not match COMMERCE_MODE (${commerceMode}).`,
        }
      }
      try {
        const res = await fetcher('https://api.stripe.com/v1/prices?limit=1', {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': '2025-02-24.acacia' },
        })
        return {
          ok: res.ok,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: res.ok ? 'Stripe credentials verified (read-only prices check).' : `Stripe rejected credentials (HTTP ${res.status}).`,
        }
      } catch (error) {
        return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: error instanceof Error ? error.message : 'Stripe check failed.' }
      }
    }
    if (provider === 'dodo') {
      const apiKey = merged.DODO_API_KEY?.trim()
      const businessId = merged.DODO_BUSINESS_ID?.trim()
      if (!apiKey || !businessId) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: 'Provide both DODO_API_KEY and DODO_BUSINESS_ID.',
        }
      }
      if ((commerceMode === 'live' && /^(?:dodo_)?test_/i.test(apiKey)) || (commerceMode === 'test' && /^(?:dodo_)?live_/i.test(apiKey))) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: `Dodo API key environment does not match COMMERCE_MODE (${commerceMode}).`,
        }
      }
      const base = env.COMMERCE_MODE === 'live' ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com'
      try {
        const res = await fetcher(`${base}/products?page_size=1`, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: { Authorization: `Bearer ${apiKey}` },
        })
        return {
          ok: res.ok,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: res.ok ? 'Dodo Payments credentials verified (read-only products check).' : `Dodo Payments returned HTTP ${res.status}.`,
        }
      } catch (error) {
        return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: error instanceof Error ? error.message : 'Dodo check failed.' }
      }
    }
    // Waffo Pancake credential completeness & Web Crypto RSA key import verification (zero order creation)
    const merchantId = merged.WAFFO_MERCHANT_ID?.trim() ?? ''
    const storeId = merged.WAFFO_STORE_ID?.trim() ?? ''
    const privateKey = merged.WAFFO_PRIVATE_KEY?.trim() ?? ''
    const publicKey = merged.WAFFO_WEBHOOK_PUBLIC_KEY?.trim() ?? ''
    if (!merchantId || !storeId || !privateKey) {
      return {
        ok: false,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: 'Provide WAFFO_MERCHANT_ID, WAFFO_STORE_ID, and WAFFO_PRIVATE_KEY.',
      }
    }
    const privateOk = await verifyRsaKeyImport(privateKey, 'pkcs8', ['sign'])
    const publicOk = !publicKey || (await verifyRsaKeyImport(publicKey, 'spki', ['verify']))
    return {
      ok: privateOk && publicOk,
      testId: input.testId,
      latencyMs: Date.now() - started,
      summary: !privateOk
        ? 'WAFFO_PRIVATE_KEY is not a valid PKCS8 RSA private key.'
        : !publicOk
          ? 'WAFFO_WEBHOOK_PUBLIC_KEY is not a valid SPKI RSA public key.'
          : `Waffo Pancake merchant (${merchantId.slice(0, 6)}…) and RSA keys validated cryptographically.`,
    }
  }

  if (input.testId === 'test.mail') {
    const recipient = params.to?.trim() ?? ''
    if (!/^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(recipient)) {
      return {
        ok: false,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: 'Enter a valid recipient email address.',
      }
    }
    const from = merged.COMMERCE_EMAIL_FROM?.trim()
    const channel = (merged.COMMERCE_MAIL_PROVIDER || 'cloudflare').trim().toLowerCase()
    if (!from) {
      return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: 'Configure COMMERCE_EMAIL_FROM first.' }
    }
    const brand = (merged.BRAND_NAME || merged.SITE_TITLE || (typeof env.BRAND_NAME === 'string' ? env.BRAND_NAME : '') || 'FreeStack').trim()
    const isZh = params.locale === 'zh'
    const payload = {
      from,
      to: recipient,
      subject: `${brand} · ${isZh ? '测试邮件' : 'Test Email'}`,
      text: `${brand}: ${isZh ? '邮件投递通道验证成功' : 'Email delivery verified'} (${channel}) — ${new Date().toISOString()}.`,
    }
    const parseFrom = (rawFrom: string): { address: string; name?: string } => {
      const cleaned = rawFrom.replace(/[\r\n]+/g, ' ').trim()
      const m = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(cleaned)
      if (m) {
        const displayName = (m[1] ?? '').trim().replace(/^"(.*)"$/, '$1').trim()
        const address = (m[2] ?? '').trim()
        return displayName ? { address, name: displayName } : { address }
      }
      return { address: cleaned }
    }
    const sendCloudflareRestTest = async (): Promise<SettingTestResult> => {
      const accountId = merged.COMMERCE_CF_EMAIL_ACCOUNT_ID?.trim() ?? ''
      const apiToken = merged.COMMERCE_CF_EMAIL_API_TOKEN?.trim() ?? ''
      if (!/^[a-f0-9]{32}$/i.test(accountId)) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: 'COMMERCE_CF_EMAIL_ACCOUNT_ID must be a valid 32-character hexadecimal Account ID.',
          details: { transport: 'cloudflare_rest' },
        }
      }
      if (!apiToken) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: 'Provide COMMERCE_CF_EMAIL_API_TOKEN (scoped to Email Sending: Edit).',
          details: { transport: 'cloudflare_rest' },
        }
      }
      const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/email/sending/send`
      const res = await fetcher(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: parseFrom(payload.from),
          to: { address: payload.to.replace(/[\r\n]+/g, '').trim() },
          subject: payload.subject,
          text: payload.text,
        }),
      })
      if (!res.ok) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: `Cloudflare Email REST API returned HTTP ${res.status}.`,
          details: { transport: 'cloudflare_rest', status: res.status },
        }
      }
      let cfBody: { success?: unknown } | null = null
      try {
        cfBody = (await res.json()) as { success?: unknown }
      } catch {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: 'Cloudflare Email REST API returned an unreadable response.',
          details: { transport: 'cloudflare_rest', status: res.status },
        }
      }
      if (cfBody?.success !== true) {
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: 'Cloudflare Email REST API rejected the message (success=false).',
          details: { transport: 'cloudflare_rest', status: res.status },
        }
      }
      return {
        ok: true,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: 'Test email accepted by Cloudflare Email REST API.',
        details: { transport: 'cloudflare_rest', status: res.status },
      }
    }
    try {
      if (channel === 'cloudflare') {
        const binding = env.COMMERCE_EMAIL as { send?: (msg: typeof payload) => Promise<unknown> } | undefined
        if (binding?.send) {
          await binding.send(payload)
          return {
            ok: true,
            testId: input.testId,
            latencyMs: Date.now() - started,
            summary: 'Test email dispatched via Cloudflare native Email Binding.',
            details: { transport: 'native_binding' },
          }
        }
        if (merged.COMMERCE_CF_EMAIL_ACCOUNT_ID?.trim() && merged.COMMERCE_CF_EMAIL_API_TOKEN?.trim()) {
          return await sendCloudflareRestTest()
        }
        return {
          ok: false,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: 'Cloudflare COMMERCE_EMAIL binding is not attached, and Cloudflare REST credentials are not configured.',
          details: { transport: 'not_configured' },
        }
      }
      if (channel === 'cloudflare_rest') {
        return await sendCloudflareRestTest()
      }
      if (channel === 'resend') {
        const key = merged.COMMERCE_RESEND_API_KEY?.trim()
        if (!key) return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: 'Provide COMMERCE_RESEND_API_KEY.' }
        const res = await fetcher('https://api.resend.com/emails', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, to: [recipient] }),
        })
        return {
          ok: res.ok,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: res.ok ? 'Test email accepted by Resend API.' : `Resend API returned HTTP ${res.status}.`,
        }
      }
      if (channel === 'smtp_relay') {
        const relayUrl = merged.COMMERCE_SMTP_RELAY_URL?.trim()
        if (!relayUrl) return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: 'Provide COMMERCE_SMTP_RELAY_URL.' }
        const safeUrl = assertSafeOutboundUrl(relayUrl, 'SMTP Relay URL')
        const token = merged.COMMERCE_SMTP_RELAY_TOKEN?.trim()
        const res = await fetcher(safeUrl.href, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(payload),
        })
        return {
          ok: res.ok,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: res.ok ? 'Test email accepted by SMTP relay.' : `SMTP relay returned HTTP ${res.status}.`,
        }
      }
      return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: `Unsupported mail provider: ${channel}` }
    } catch (error) {
      return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: error instanceof Error ? error.message : 'Mail test failed.' }
    }
  }

  if (input.testId === 'test.storage_ai') {
    const target = params.target || 'r2'
    if (target === 'r2') {
      const bucket = env.MEDIA_BUCKET as {
        put?: (key: string, value: Uint8Array) => Promise<unknown>
        head?: (key: string) => Promise<{ size: number } | null>
        delete?: (key: string) => Promise<void>
      } | undefined
      if (!bucket?.put || !bucket?.head || !bucket?.delete) {
        return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: 'Native R2 binding MEDIA_BUCKET is not attached.' }
      }
      const probeKey = `_admin_healthcheck/${crypto.randomUUID()}.txt`
      try {
        await bucket.put(probeKey, new TextEncoder().encode('ok'))
        const head = await bucket.head(probeKey)
        await bucket.delete(probeKey)
        return {
          ok: Boolean(head && head.size > 0),
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: head ? 'Native Cloudflare R2 write/head/delete probe succeeded.' : 'R2 probe readback returned empty.',
        }
      } catch (error) {
        await bucket.delete(probeKey).catch(() => {})
        return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: error instanceof Error ? error.message : 'R2 probe failed.' }
      }
    }

    if (target === 'ai_text') {
      const provider = (merged.MEDIA_TEXT_PROVIDER || 'bf16').toLowerCase()
      const apiKey = provider === 'openrouter' ? merged.OPENROUTER_API_KEY?.trim() : merged.BF16_API_KEY?.trim()
      if (!apiKey) {
        return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: `Provide API key for ${provider}.` }
      }
      const rawBase = merged.BF16_BASE_URL?.trim() || 'https://api.bf16.ai'
      if (provider !== 'openrouter' && !secureOrigin(rawBase)) {
        return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: 'BF16_BASE_URL must be a root HTTPS origin without a path.' }
      }
      const probeUrl = provider === 'openrouter' ? 'https://openrouter.ai/api/v1/models' : `${new URL(rawBase).origin}/v1/models`
      try {
        const safeUrl = assertSafeOutboundUrl(probeUrl, 'AI provider base URL')
        const res = await fetcher(safeUrl.href, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: { Authorization: `Bearer ${apiKey}` },
        })
        return {
          ok: res.ok,
          testId: input.testId,
          latencyMs: Date.now() - started,
          summary: res.ok ? `Connected to ${provider} models endpoint.` : `${provider} returned HTTP ${res.status}.`,
        }
      } catch (error) {
        return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: error instanceof Error ? error.message : 'AI provider probe failed.' }
      }
    }

    // EvoLink probe
    const evoKey = merged.EVOLINK_API_KEY?.trim()
    const evoBase = merged.EVOLINK_BASE_URL?.trim() || 'https://api.evolink.ai'
    if (!evoKey) {
      return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: 'Provide EVOLINK_API_KEY.' }
    }
    if (!secureOrigin(evoBase)) {
      return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: 'EVOLINK_BASE_URL must be a root HTTPS origin without a path.' }
    }
    try {
      const safeBase = assertSafeOutboundUrl(`${new URL(evoBase).origin}/v1/models`, 'EvoLink base URL')
      const res = await fetcher(safeBase.href, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${evoKey}` },
      })
      return {
        ok: res.ok,
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: res.ok ? 'EvoLink API authentication succeeded.' : `EvoLink returned HTTP ${res.status}.`,
      }
    } catch (error) {
      return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: error instanceof Error ? error.message : 'EvoLink probe failed.' }
    }
  }

  if (input.testId === 'test.widget') {
    const provider = (merged.SUPPORT_CHAT_PROVIDER || 'none').toLowerCase()
    if (provider === 'none') {
      return { ok: true, testId: input.testId, latencyMs: Date.now() - started, summary: 'Chat widget is disabled.' }
    }
    if (provider === 'crisp') {
      const valid = safeEmbedSetting('crisp', merged.CRISP_WEBSITE_ID)
      return {
        ok: Boolean(valid),
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: valid ? 'Crisp Website UUID passed strict allowlist validation.' : 'CRISP_WEBSITE_ID must be a valid 36-character UUID.',
      }
    }
    if (provider === 'tawk') {
      const valid = safeEmbedSetting('tawk', merged.TAWK_PROPERTY_ID)
      return {
        ok: Boolean(valid),
        testId: input.testId,
        latencyMs: Date.now() - started,
        summary: valid ? 'Tawk.to property/widget ID passed strict allowlist validation.' : 'TAWK_PROPERTY_ID must match <24-hex>/<widgetId>.',
      }
    }
    return { ok: false, testId: input.testId, latencyMs: Date.now() - started, summary: `Unknown widget provider "${provider}".` }
  }

  if (input.testId === 'test.ops_notify') {
    const channel = (params.channel || 'telegram') as OpsNotifyChannel
    const dispatcher = createOpsNotifyDispatcher(store, fetcher)
    const outcome = await dispatcher.sendTest(channel, input.configOverrides, params.message)
    return {
      ok: outcome.ok,
      testId: input.testId,
      latencyMs: outcome.latencyMs,
      summary: outcome.summary,
      ...(outcome.status !== undefined ? { details: { status: outcome.status } } : {}),
    }
  }

  throw new AdminOperationError('unknown_test', `Unknown connectivity test "${input.testId}".`, 400)
}

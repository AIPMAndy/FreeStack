import type { SettingFieldSchema, SettingGroupSchema } from './contracts'

export const ENC_PREFIX = 'enc:v1:'
const HKDF_SALT = 'freestack-runtime-config-v1'
const HKDF_INFO = 'freestack-aes-256-gcm-key'
const LEGACY_HKDF_SALT = 'a7s-builder-runtime-config-v1'
const LEGACY_HKDF_INFO = 'a7s-builder-aes-256-gcm-key'
const MASK_BULLETS = '••••••••'

/**
 * Infrastructure & cryptographic root keys that MUST remain exclusively controlled by
 * Worker bindings / secrets (`env`). They can NEVER be stored in or overridden by D1 config.
 */
export const PROTECTED_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'SESSION_SECRET',
  'COMMERCE_AUTH_SECRET',
  'RUNTIME_CONFIG_MASTER_KEY',
  'DEMO_ACCESS_CODE',
  'VERSION_READ_TOKEN',
  'A7S_ADMIN_AUTH',
  'A7S_OWNER_EMAIL',
  'A7S_ACCESS_AUD',
  'A7S_ACCESS_TEAM',
  'A7S_ACCESS_ISSUER',
  'A7S_SECRET_KEY',
  'ADMIN_AGENT_ENABLED',
  'TURNSTILE_SECRET_KEY',
  'COMMERCE_DB',
  'COMMERCE_MODE',
  'COMMERCE_ORIGIN',
  'COMMERCE_REVIEW_OWNER',
  'COMMERCE_EMAIL',
  'WAITLIST_DB',
  'MEDIA_OWNER_DB',
  'MEDIA_DB',
  'MEDIA_BUCKET',
  'MEDIA_QUEUE',
  'SANDBOX_CONTAINER',
  'ASSETS',
  'OFFICIAL_DEMO',
  'TEST_PROTECTION',
  'DEMO_MODE',
  'MEDIA_OWNER_MODE',
  'COMMERCE_LOCAL_PREVIEW',
  'RATE_LIMIT_WINDOW_SECONDS',
  'RATE_LIMIT_MAX_REQUESTS',
  'RATE_LIMIT_ADMIN_MAX',
  'RATE_LIMIT_WAITLIST_MAX',
  'RATE_LIMIT_AUTH_MAX',
])

const PROTECTED_CONFIG_PREFIXES = ['RATE_LIMIT_'] as const

export function normalizeConfigKey(key: string): string {
  return key.trim().toUpperCase().replaceAll('-', '_')
}

export function isProtectedConfigKey(key: string): boolean {
  if (typeof key !== 'string') return false
  const normalized = normalizeConfigKey(key)
  if (PROTECTED_CONFIG_KEYS.has(normalized)) return true
  return PROTECTED_CONFIG_PREFIXES.some(prefix => normalized.startsWith(prefix))
}

export function isSecretField(field: Pick<SettingFieldSchema, 'secret' | 'type'>): boolean {
  return Boolean(field.secret || field.type === 'secret')
}

export class RuntimeConfigError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'RuntimeConfigError'
    this.code = code
    this.status = status
  }
}

export interface D1PreparedLike {
  bind(...values: unknown[]): D1PreparedLike
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run(): Promise<unknown>
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedLike
  batch<T = unknown>(statements: D1PreparedLike[]): Promise<T[]>
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '')
}

function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> {
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new RuntimeConfigError('invalid_ciphertext', 'Encrypted payload is not valid base64url.', 500)
  }
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (encoded.length % 4)) % 4)
  let binary: string
  try {
    binary = atob(padded)
  } catch {
    throw new RuntimeConfigError('invalid_ciphertext', 'Encrypted payload could not be decoded.', 500)
  }
  const out = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

// Per-isolate CryptoKey cache keyed by SHA-256 fingerprint of masterSecret.
const derivedKeyCache = new Map<string, Promise<CryptoKey>>()

async function secretFingerprint(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(secret))
  return toBase64Url(new Uint8Array(digest))
}

async function deriveWithHkdf(masterSecret: string, salt: string, info: string, namespace: string): Promise<CryptoKey> {
  if (!masterSecret || masterSecret.length < 32) {
    throw new RuntimeConfigError(
      'master_secret_too_short',
      'Runtime config master secret must be at least 32 characters.',
      503,
    )
  }
  const fingerprint = await secretFingerprint(masterSecret)
  const cacheKey = namespace + ':' + fingerprint
  const existing = derivedKeyCache.get(cacheKey)
  if (existing) return existing

  const promise = (async () => {
    const baseKey = await crypto.subtle.importKey('raw', encoder.encode(masterSecret), 'HKDF', false, ['deriveKey'])
    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: encoder.encode(salt),
        info: encoder.encode(info),
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  })().catch(error => {
    derivedKeyCache.delete(cacheKey)
    throw error
  })

  derivedKeyCache.set(cacheKey, promise)
  return promise
}

export async function deriveConfigAesKey(masterSecret: string): Promise<CryptoKey> {
  return deriveWithHkdf(masterSecret, HKDF_SALT, HKDF_INFO, 'freestack')
}

// Existing upstream-generated deployments keep readable secrets after upgrading to FreeStack.
async function deriveLegacyConfigAesKey(masterSecret: string): Promise<CryptoKey> {
  return deriveWithHkdf(masterSecret, LEGACY_HKDF_SALT, LEGACY_HKDF_INFO, 'legacy')
}

export async function encryptConfigValue(plaintext: string, masterSecret: string): Promise<string> {
  const aesKey = await deriveConfigAesKey(masterSecret)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    encoder.encode(plaintext),
  )
  const payload = new Uint8Array(iv.byteLength + ciphertext.byteLength)
  payload.set(iv, 0)
  payload.set(new Uint8Array(ciphertext), iv.byteLength)
  return ENC_PREFIX + toBase64Url(payload)
}

export async function decryptConfigValue(stored: string, masterSecret: string): Promise<string> {
  if (!stored.startsWith(ENC_PREFIX)) {
    throw new RuntimeConfigError('invalid_ciphertext', 'Expected enc:v1: prefixed ciphertext.', 500)
  }
  const raw = fromBase64Url(stored.slice(ENC_PREFIX.length))
  // 12-byte IV + 16-byte GCM authentication tag (empty plaintext has exact length 28)
  if (raw.byteLength < 12 + 16) {
    throw new RuntimeConfigError('invalid_ciphertext', 'Encrypted payload is truncated.', 500)
  }
  const iv = raw.slice(0, 12)
  const ciphertext = raw.slice(12)
  const aesKey = await deriveConfigAesKey(masterSecret)
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ciphertext)
    return decoder.decode(plain)
  } catch {
    try {
      const legacyKey = await deriveLegacyConfigAesKey(masterSecret)
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, legacyKey, ciphertext)
      return decoder.decode(plain)
    } catch {
      throw new RuntimeConfigError('decryption_failed', 'Failed to decrypt runtime config secret.', 500)
    }
  }
}

export function maskSecretValue(plaintext: string | null | undefined): string {
  if (!plaintext) return ''
  if (plaintext.length <= 8) return MASK_BULLETS
  return MASK_BULLETS + plaintext.slice(-4)
}

export function isMaskedPlaceholder(value: unknown): boolean {
  return typeof value === 'string' && value.trim().startsWith(MASK_BULLETS)
}

export interface EndpointSecretBinding {
  endpointKey: string
  secretKeys: readonly string[]
}

/**
 * SSRF secret-exfiltration defense:
 * Whenever an external endpoint URL's effective target changes (including clearing a DB override
 * that falls back to an `env` or `defaultValue` URL), every bound secret key that remains active
 * MUST be explicitly resupplied in plaintext (never kept via mask or omitted).
 */
export function assertEndpointSecretsResupplied(
  patch: Record<string, string | null | undefined>,
  currentValues: Record<string, string | undefined>,
  bindings: readonly EndpointSecretBinding[],
  fallbackValues: Record<string, string | undefined> = {},
): void {
  for (const binding of bindings) {
    if (!Object.hasOwn(patch, binding.endpointKey)) continue
    const rawIncoming = patch[binding.endpointKey]
    const effectiveNextUrl =
      rawIncoming === null || rawIncoming === ''
        ? (fallbackValues[binding.endpointKey] ?? '').trim()
        : typeof rawIncoming === 'string'
          ? rawIncoming.trim()
          : ''
    const currentUrl = (currentValues[binding.endpointKey] ?? '').trim()
    if (!effectiveNextUrl || effectiveNextUrl === currentUrl) continue

    for (const secretKey of binding.secretKeys) {
      const existingSecret = currentValues[secretKey]
      const fallbackSecret = fallbackValues[secretKey]
      const incomingSecret = patch[secretKey]

      // If caller explicitly clears the secret AND no fallback secret exists in env/default, no secret can leak.
      const explicitlyCleared = Object.hasOwn(patch, secretKey) && (incomingSecret === null || incomingSecret === '')
      if (explicitlyCleared && !fallbackSecret) continue

      if (!existingSecret && !fallbackSecret) continue
      if (typeof incomingSecret !== 'string' || !incomingSecret.trim() || isMaskedPlaceholder(incomingSecret)) {
        throw new RuntimeConfigError(
          'endpoint_secret_resupply_required',
          `Changing ${binding.endpointKey} requires resupplying ${secretKey} in plaintext.`,
          400,
        )
      }
    }
  }
}

export interface RuntimeConfigRow {
  key: string
  value: string
  encrypted: number
  updated_at: number
  updated_by: string | null
}

export const RUNTIME_CONFIG_TABLE_SQL = `CREATE TABLE IF NOT EXISTS starter_runtime_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0 CHECK (encrypted IN (0, 1)),
  updated_at INTEGER NOT NULL,
  updated_by TEXT
)`

export interface RuntimeConfigStoreOptions {
  db?: D1DatabaseLike | null
  env: Record<string, unknown>
  masterSecret?: string | null
  schema: readonly SettingGroupSchema[]
  ttlMs?: number
  nowMs?: () => number
}

export interface AdminConfigEntry {
  value: string
  masked: boolean
  source: 'db' | 'env' | 'default'
  encrypted: boolean
  corrupted?: boolean
}

export interface RuntimeConfigStore {
  getPublicConfig(): Promise<Record<string, string>>
  getAdminConfig(): Promise<Record<string, AdminConfigEntry>>
  getServerValue(key: string): Promise<string | undefined>
  getServerOverrides(): Promise<{ values: ReadonlyMap<string, string>; corruptedKeys: readonly string[] }>
  update(patch: Record<string, string | null | undefined>, actor: string): Promise<{ updatedKeys: string[] }>
  withOverrides(overrides: Record<string, string | null | undefined>): Promise<Record<string, string | undefined>>
  invalidate(): void
}

export function createRuntimeConfigStore(options: RuntimeConfigStoreOptions): RuntimeConfigStore {
  const ttlMs = Math.max(1_000, Math.min(options.ttlMs ?? 20_000, 60_000))
  const nowMs = options.nowMs ?? (() => Date.now())
  const fieldByKey = new Map<string, SettingFieldSchema>()
  const endpointBindings: EndpointSecretBinding[] = []

  for (const group of options.schema) {
    for (const field of group.fields) {
      if (isProtectedConfigKey(field.key)) {
        throw new RuntimeConfigError(
          'protected_config_key',
          `Protected infrastructure key "${field.key}" cannot be registered in runtime config schema.`,
          400,
        )
      }
      fieldByKey.set(field.key, field)
      if (field.endpointSecretKeys && field.endpointSecretKeys.length > 0) {
        endpointBindings.push({
          endpointKey: field.key,
          secretKeys: field.endpointSecretKeys,
        })
      }
    }
  }

  let cache: { expiresAt: number; rows: Map<string, RuntimeConfigRow> } | null = null

  function resolveMasterSecret(): string {
    return (
      options.masterSecret ??
      (typeof options.env.RUNTIME_CONFIG_MASTER_KEY === 'string' ? options.env.RUNTIME_CONFIG_MASTER_KEY : '')
    )
  }

  function resolveFallbackValue(key: string): string | undefined {
    const envRaw = options.env[key]
    if (typeof envRaw === 'string' && envRaw.length > 0) return envRaw
    const schemaField = fieldByKey.get(key)
    if (schemaField?.defaultValue !== undefined) return String(schemaField.defaultValue)
    return undefined
  }

  async function loadDbRows(): Promise<Map<string, RuntimeConfigRow>> {
    if (!options.db) return new Map()
    const currentNow = nowMs()
    if (cache && cache.expiresAt > currentNow) return cache.rows

    try {
      const res = await options.db
        .prepare('SELECT key, value, encrypted, updated_at, updated_by FROM starter_runtime_config')
        .bind()
        .all<RuntimeConfigRow>()
      const map = new Map<string, RuntimeConfigRow>()
      for (const row of res.results) {
        if (!isProtectedConfigKey(row.key)) {
          map.set(row.key, row)
        }
      }
      cache = { expiresAt: currentNow + ttlMs, rows: map }
      return map
    } catch (error) {
      if (error instanceof Error && /no such table:\s*(?:main\.)?starter_runtime_config/i.test(error.message)) {
        const empty = new Map<string, RuntimeConfigRow>()
        cache = { expiresAt: currentNow + ttlMs, rows: empty }
        return empty
      }
      throw error
    }
  }

  async function resolvePlainValue(
    key: string,
    rows: Map<string, RuntimeConfigRow>,
    { tolerateCorrupted = false }: { tolerateCorrupted?: boolean } = {},
  ): Promise<{
    value: string | undefined
    source: 'db' | 'env' | 'default'
    encrypted: boolean
    corrupted?: boolean
  }> {
    const envRaw = options.env[key]
    const envValue = typeof envRaw === 'string' && envRaw.length > 0 ? envRaw : undefined

    if (isProtectedConfigKey(key)) {
      return { value: envValue, source: envValue !== undefined ? 'env' : 'default', encrypted: false }
    }

    const row = rows.get(key)
    if (row) {
      if (row.encrypted === 1) {
        try {
          const decrypted = await decryptConfigValue(row.value, resolveMasterSecret())
          return { value: decrypted, source: 'db', encrypted: true }
        } catch (error) {
          if (tolerateCorrupted) {
            return { value: undefined, source: 'db', encrypted: true, corrupted: true }
          }
          throw error
        }
      }
      return { value: row.value, source: 'db', encrypted: false }
    }

    if (envValue !== undefined) {
      return { value: envValue, source: 'env', encrypted: false }
    }

    const schemaField = fieldByKey.get(key)
    if (schemaField?.defaultValue !== undefined) {
      return { value: String(schemaField.defaultValue), source: 'default', encrypted: false }
    }

    return { value: undefined, source: 'default', encrypted: false }
  }

  async function buildEndpointCheckContext(
    keysToCheck: ReadonlySet<string>,
    rows: Map<string, RuntimeConfigRow>,
  ): Promise<{ currentValues: Record<string, string | undefined>; fallbackValues: Record<string, string | undefined> }> {
    const currentValues: Record<string, string | undefined> = {}
    const fallbackValues: Record<string, string | undefined> = {}

    for (const binding of endpointBindings) {
      if (!keysToCheck.has(binding.endpointKey)) continue
      const ep = await resolvePlainValue(binding.endpointKey, rows, { tolerateCorrupted: true })
      currentValues[binding.endpointKey] = ep.value
      fallbackValues[binding.endpointKey] = resolveFallbackValue(binding.endpointKey)

      for (const secretKey of binding.secretKeys) {
        const sec = await resolvePlainValue(secretKey, rows, { tolerateCorrupted: true })
        // A corrupted stored secret still counts as an active stored secret until resupplied or cleared.
        currentValues[secretKey] = sec.corrupted ? '__corrupted__' : sec.value
        fallbackValues[secretKey] = resolveFallbackValue(secretKey)
      }
    }
    return { currentValues, fallbackValues }
  }

  return {
    invalidate() {
      cache = null
    },

    async getPublicConfig() {
      const rows = await loadDbRows()
      const out: Record<string, string> = {}
      for (const [key, field] of fieldByKey.entries()) {
        if (!field.publicVisible || isSecretField(field) || isProtectedConfigKey(key)) continue
        const resolved = await resolvePlainValue(key, rows)
        if (resolved.value !== undefined) out[key] = resolved.value
      }
      return out
    },

    async getAdminConfig() {
      const rows = await loadDbRows()
      const out: Record<string, AdminConfigEntry> = {}
      for (const [key, field] of fieldByKey.entries()) {
        if (isProtectedConfigKey(key)) continue
        const resolved = await resolvePlainValue(key, rows, { tolerateCorrupted: true })
        const secret = isSecretField(field)
        if (resolved.corrupted) {
          out[key] = {
            value: '',
            masked: true,
            source: resolved.source,
            encrypted: true,
            corrupted: true,
          }
          continue
        }
        out[key] = {
          value: secret ? maskSecretValue(resolved.value) : (resolved.value ?? ''),
          masked: secret && Boolean(resolved.value),
          source: resolved.source,
          encrypted: resolved.encrypted,
        }
      }
      return out
    },

    async getServerValue(key: string) {
      const rows = await loadDbRows()
      return (await resolvePlainValue(key, rows)).value
    },

    async getServerOverrides() {
      const rows = await loadDbRows()
      const values = new Map<string, string>()
      const corruptedKeys: string[] = []
      for (const key of fieldByKey.keys()) {
        if (isProtectedConfigKey(key)) continue
        const row = rows.get(key)
        if (!row) continue
        const resolved = await resolvePlainValue(key, rows, { tolerateCorrupted: true })
        if (resolved.corrupted || resolved.value === undefined) {
          if (resolved.corrupted) corruptedKeys.push(key)
          continue
        }
        values.set(key, resolved.value)
      }
      return { values, corruptedKeys }
    },

    async update(patch: Record<string, string | null | undefined>, actor: string) {
      if (!options.db) {
        throw new RuntimeConfigError('config_db_unavailable', 'Runtime config database is not configured.', 503)
      }

      for (const key of Object.keys(patch)) {
        if (isProtectedConfigKey(key)) {
          throw new RuntimeConfigError(
            'protected_config_key',
            `Configuration key "${key}" is infrastructure-protected and cannot be modified at runtime.`,
            403,
          )
        }
        if (!fieldByKey.has(key)) {
          throw new RuntimeConfigError('unknown_config_key', `Unknown runtime configuration key "${key}".`, 400)
        }
      }

      const normalizedPatch: Record<string, string | null | undefined> = { ...patch }
      for (const [key, raw] of Object.entries(normalizedPatch)) {
        if (raw === null || raw === undefined || raw === '') continue
        if (typeof raw !== 'string') {
          throw new RuntimeConfigError('invalid_field_value', `Configuration value for "${key}" must be a string.`, 400)
        }
        const field = fieldByKey.get(key)!
        if (isSecretField(field) && isMaskedPlaceholder(raw)) continue
        if (field.type === 'boolean') {
          const clean = raw.trim().toLowerCase()
          if (clean === 'true' || clean === '1') normalizedPatch[key] = 'true'
          else if (clean === 'false' || clean === '0') normalizedPatch[key] = 'false'
          else {
            throw new RuntimeConfigError('invalid_field_value', `Configuration "${key}" expects a boolean (true/false).`, 400)
          }
        } else if (field.type === 'number') {
          const trimmed = raw.trim()
          if (!trimmed || !Number.isFinite(Number(trimmed))) {
            throw new RuntimeConfigError('invalid_field_value', `Configuration "${key}" expects a finite number.`, 400)
          }
        } else if (field.type === 'select' && field.options && field.options.length > 0) {
          if (!field.options.some(option => option.value === raw)) {
            throw new RuntimeConfigError('invalid_field_value', `Configuration "${key}" must be one of its allowed options.`, 400)
          }
        }
      }

      const rows = await loadDbRows()
      const patchKeys = new Set(Object.keys(normalizedPatch))
      const { currentValues, fallbackValues } = await buildEndpointCheckContext(patchKeys, rows)
      assertEndpointSecretsResupplied(normalizedPatch, currentValues, endpointBindings, fallbackValues)

      const statements: D1PreparedLike[] = []
      const updatedKeys: string[] = []
      const timestamp = Math.floor(nowMs() / 1000)
      const master = resolveMasterSecret()

      for (const [key, raw] of Object.entries(normalizedPatch)) {
        const field = fieldByKey.get(key)!
        const secret = isSecretField(field)
        if (secret && isMaskedPlaceholder(raw)) {
          // Masked round-trip preserves the existing encrypted value untouched.
          continue
        }
        if (raw === null || raw === '') {
          statements.push(options.db.prepare('DELETE FROM starter_runtime_config WHERE key = ?').bind(key))
          updatedKeys.push(key)
          continue
        }
        if (typeof raw !== 'string') continue
        const storedValue = secret ? await encryptConfigValue(raw, master) : raw
        const encryptedFlag = secret ? 1 : 0
        statements.push(
          options.db
            .prepare(
              `INSERT INTO starter_runtime_config(key, value, encrypted, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET
                 value = excluded.value,
                 encrypted = excluded.encrypted,
                 updated_at = excluded.updated_at,
                 updated_by = excluded.updated_by`,
            )
            .bind(key, storedValue, encryptedFlag, timestamp, actor),
        )
        updatedKeys.push(key)
      }

      if (statements.length > 0) {
        await options.db.batch(statements)
        cache = null
      }
      return { updatedKeys }
    },

    async withOverrides(overrides: Record<string, string | null | undefined>) {
      for (const key of Object.keys(overrides)) {
        if (isProtectedConfigKey(key)) {
          throw new RuntimeConfigError('protected_config_key', `Cannot override protected key "${key}".`, 403)
        }
      }

      const rows = await loadDbRows()
      const overrideKeys = new Set(Object.keys(overrides))
      const { currentValues: epCurrent, fallbackValues } = await buildEndpointCheckContext(overrideKeys, rows)
      assertEndpointSecretsResupplied(overrides, epCurrent, endpointBindings, fallbackValues)

      const merged: Record<string, string | undefined> = {}
      for (const key of fieldByKey.keys()) {
        const field = fieldByKey.get(key)!
        const secret = isSecretField(field)
        const hasOverride = Object.hasOwn(overrides, key) && overrides[key] !== undefined
        const raw = hasOverride ? overrides[key] : undefined

        if (hasOverride && !(secret && isMaskedPlaceholder(raw))) {
          if (raw === null || raw === '') {
            merged[key] = resolveFallbackValue(key)
          } else if (typeof raw === 'string') {
            merged[key] = raw
          }
          continue
        }

        const resolved = await resolvePlainValue(key, rows, { tolerateCorrupted: true })
        merged[key] = resolved.value
      }
      return merged
    },
  }
}

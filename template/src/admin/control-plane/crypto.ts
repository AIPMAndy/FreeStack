const textEncoder = new TextEncoder()

export const ADMIN_AGENT_KEY_PREFIX = 'a7s_adm_'
export const ADMIN_AGENT_KEY_PATTERN = /^a7s_adm_[A-Za-z0-9_-]{43}$/
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '')
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value))
  return toHex(new Uint8Array(digest))
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, textEncoder.encode(message))
  return toHex(new Uint8Array(signature))
}

export function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export function isValidAdminAgentKeyFormat(raw: unknown): raw is string {
  return typeof raw === 'string' && ADMIN_AGENT_KEY_PATTERN.test(raw)
}

export function isValidIdempotencyKey(raw: unknown): raw is string {
  return typeof raw === 'string' && IDEMPOTENCY_KEY_PATTERN.test(raw)
}

export async function generateAdminAgentKey(): Promise<{
  readonly rawKey: string
  readonly keyHash: string
  readonly keyPrefix: string
}> {
  const entropy = crypto.getRandomValues(new Uint8Array(32))
  const rawKey = ADMIN_AGENT_KEY_PREFIX + toBase64Url(entropy)
  const keyHash = await sha256Hex(rawKey)
  const keyPrefix = rawKey.slice(0, 14)
  return { rawKey, keyHash, keyPrefix }
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    return value.map(item => (item === undefined ? null : canonicalizeValue(item)))
  }
  const obj = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  const keys = Object.keys(obj).sort()
  for (const key of keys) {
    const val = obj[key]
    if (val === undefined) continue
    sorted[key] = canonicalizeValue(val)
  }
  return sorted
}

/**
 * Deterministic recursively key-sorted JSON serializer used for HMAC input hashing.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value))
}

export async function computeInputHash(
  secret: string,
  operationId: string,
  canonicalInputJson: string,
): Promise<string> {
  return hmacSha256Hex(secret, `${operationId}\0${canonicalInputJson}`)
}

export async function computeExecutionId(
  actorId: string,
  keyIdOrSession: string,
  operationId: string,
  idempotencyKey: string,
): Promise<string> {
  return sha256Hex(JSON.stringify([actorId, keyIdOrSession, operationId, idempotencyKey]))
}

export function redactAdminSecrets(input: string): string {
  return input.replace(/a7s_adm_[A-Za-z0-9_-]+/g, 'a7s_adm_[REDACTED]')
}

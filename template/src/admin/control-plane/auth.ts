import { registerAdminAgentAuthenticator, type AdminEnv } from '../auth.ts'
import type { CloudflareRateLimitBinding, RateLimitEnv } from '../../rate-limit.ts'
import {
  AdminOperationError,
  type AdminAgentPolicy,
  type AdminControlPlaneEnv,
  type AdminDatabase,
  type AdminPrincipal,
} from './contracts.ts'
import { hmacSha256Hex, isValidAdminAgentKeyFormat, sha256Hex } from './crypto.ts'
import { parseStoredAgentCapabilities, parseStoredAgentPolicy } from './policy.ts'

export const LAST_USED_THROTTLE_SECONDS = 60

export interface AuthenticatedAdminAgent {
  readonly principal: Extract<AdminPrincipal, { kind: 'admin_agent' }>
  readonly agentName: string
  readonly keyPrefix: string
  readonly db: AdminDatabase
  readonly environment: 'test' | 'live'
  readonly origin: string
}

export interface AdminRateLimitBucketSpec {
  readonly scope: string
  readonly windowSeconds: number
  readonly ipLimit: number
  readonly subjectLimit: number
}

export const ADMIN_RATE_LIMIT_BUCKETS = {
  agentRead: { scope: 'admin-agent-read', windowSeconds: 60, ipLimit: 180, subjectLimit: 120 },
  agentWrite: { scope: 'admin-agent-write', windowSeconds: 60, ipLimit: 40, subjectLimit: 20 },
  ownerControl: { scope: 'admin-owner-ctrl', windowSeconds: 60, ipLimit: 60, subjectLimit: 30 },
} as const satisfies Record<string, AdminRateLimitBucketSpec>

interface BatchRowResult<T> {
  results?: T[]
  meta?: { changes?: number }
}

function readBatchFirst<T>(entry: unknown): T | null {
  if (!entry || typeof entry !== 'object') return null
  const results = (entry as BatchRowResult<T>).results
  if (!Array.isArray(results) || results.length === 0) return null
  return results[0] ?? null
}

function readBatchChanges(entry: unknown): number {
  if (!entry || typeof entry !== 'object') return 0
  const changes = (entry as BatchRowResult<unknown>).meta?.changes
  return typeof changes === 'number' ? changes : 0
}

export function resolveAdminDb(env: AdminControlPlaneEnv): AdminDatabase | null {
  const candidate = env.COMMERCE_DB
  if (candidate && typeof candidate === 'object' && 'prepare' in candidate && 'batch' in candidate) {
    return candidate as AdminDatabase
  }
  return null
}

export function isAdminAgentControlPlaneEnabled(env: AdminControlPlaneEnv): boolean {
  if (env.OFFICIAL_DEMO === 'true' || env.MEDIA_OWNER_MODE === 'true') return false
  if (env.TEST_PROTECTION === 'true' || env.COMMERCE_LOCAL_PREVIEW === 'true') return false
  if (env.DEMO_MODE !== 'false') return false
  if (env.ADMIN_AGENT_ENABLED === 'false') return false
  return resolveAdminDb(env) !== null
}

export function isHumanOwnerControlPlaneEnabled(env: AdminControlPlaneEnv): boolean {
  if (env.OFFICIAL_DEMO === 'true' || env.MEDIA_OWNER_MODE === 'true') return false
  if (env.TEST_PROTECTION === 'true' || env.COMMERCE_LOCAL_PREVIEW === 'true') return false
  if (env.DEMO_MODE !== 'false') return false
  return resolveAdminDb(env) !== null
}

export function extractClientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP')?.trim() ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    request.headers.get('X-Real-IP')?.trim() ||
    'local'
  )
}

function validateEnvOriginAndMode(request: Request, env: AdminControlPlaneEnv): {
  db: AdminDatabase
  environment: 'test' | 'live'
  origin: string
  secret: string
} {
  const db = resolveAdminDb(env)
  const environment = env.COMMERCE_MODE === 'test' || env.COMMERCE_MODE === 'live' ? env.COMMERCE_MODE : null
  const origin = new URL(request.url).origin
  const secret = typeof env.COMMERCE_AUTH_SECRET === 'string' ? env.COMMERCE_AUTH_SECRET : ''
  const isAllowedOrigin =
    origin.startsWith('https://') ||
    (environment === 'test' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))

  if (
    !db ||
    !environment ||
    env.COMMERCE_ORIGIN !== origin ||
    secret.length < 32 ||
    !isAllowedOrigin
  ) {
    throw new AdminOperationError('environment_unavailable', 'Admin control plane environment is not bound.', 503)
  }
  return { db, environment, origin, secret }
}

/**
 * Single-slot `starter_environment` isolation check preventing cross-environment DB mixups.
 */
export async function assertBoundEnvironment(
  request: Request,
  env: AdminControlPlaneEnv,
): Promise<{
  readonly db: AdminDatabase
  readonly environment: 'test' | 'live'
  readonly origin: string
  readonly secret: string
}> {
  const base = validateEnvOriginAndMode(request, env)
  const row = await base.db
    .prepare('SELECT origin, mode FROM starter_environment WHERE slot = 1')
    .bind()
    .first<{ origin: string; mode: string }>()
  if (row?.origin !== base.origin || row.mode !== base.environment) {
    throw new AdminOperationError('environment_mismatch', 'Database environment binding mismatch.', 503)
  }
  return base
}

async function rateBucketHash(secret: string, key: string): Promise<string> {
  return hmacSha256Hex(secret, `rl:${key}`)
}

function selectRateLimitBinding(
  env: AdminControlPlaneEnv & RateLimitEnv,
  scope: string,
): CloudflareRateLimitBinding | undefined {
  if (scope.startsWith('admin-agent-')) {
    return env.RATE_LIMIT_MCP ?? env.RATE_LIMIT_API ?? env.RATE_LIMITER
  }
  return env.RATE_LIMIT_API ?? env.RATE_LIMITER
}

interface SlidingWindowParams {
  readonly currentBucket: string
  readonly previousBucket: string
  readonly weight: number
  readonly expires: number
  readonly limit: number
  readonly retryAfter: number
}

async function prepareSlidingWindow(
  secret: string,
  scope: string,
  dimension: string,
  identifier: string,
  limit: number,
  windowSeconds: number,
  nowEpoch: number,
): Promise<SlidingWindowParams> {
  const windowIndex = Math.floor(nowEpoch / windowSeconds)
  const elapsed = nowEpoch - windowIndex * windowSeconds
  const weight = (windowSeconds - elapsed) / windowSeconds
  const expires = (windowIndex + 2) * windowSeconds
  const [currentBucket, previousBucket] = await Promise.all([
    rateBucketHash(secret, `${scope}:${dimension}:${windowIndex}:${identifier}`),
    rateBucketHash(secret, `${scope}:${dimension}:${windowIndex - 1}:${identifier}`),
  ])
  return {
    currentBucket,
    previousBucket,
    weight,
    expires,
    limit,
    retryAfter: Math.max(1, windowSeconds - elapsed),
  }
}

function buildD1SlidingWindowStatement(
  db: AdminDatabase,
  spec: SlidingWindowParams,
  nowEpoch: number,
  keyValidityGuard?: { readonly keyHash: string },
) {
  const existencePredicate = keyValidityGuard
    ? `AND EXISTS (
         SELECT 1
           FROM starter_admin_agent_keys k
           JOIN starter_admin_agents a ON a.id = k.agent_id
          WHERE k.key_hash = ?
            AND k.revoked_at IS NULL
            AND a.disabled_at IS NULL
            AND (k.expires_at IS NULL OR k.expires_at > ?)
       )`
    : ''

  const insertParams: unknown[] = [
    spec.currentBucket,
    spec.expires,
    spec.previousBucket,
    nowEpoch,
    spec.weight,
    spec.limit,
    ...(keyValidityGuard ? [keyValidityGuard.keyHash, nowEpoch] : []),
    nowEpoch,
    nowEpoch,
    spec.previousBucket,
    nowEpoch,
    spec.weight,
    spec.limit,
    ...(keyValidityGuard ? [keyValidityGuard.keyHash, nowEpoch] : []),
  ]

  return db
    .prepare(
      `INSERT INTO starter_login_rate(bucket, hits, expires)
       SELECT ?, 1, ?
        WHERE COALESCE((SELECT hits FROM starter_login_rate WHERE bucket = ? AND expires > ?), 0) * ? < ?
          ${existencePredicate}
       ON CONFLICT(bucket) DO UPDATE
          SET hits = CASE WHEN starter_login_rate.expires <= ? THEN 1 ELSE starter_login_rate.hits + 1 END,
              expires = MAX(starter_login_rate.expires, excluded.expires)
        WHERE (CASE WHEN starter_login_rate.expires <= ? THEN 0 ELSE starter_login_rate.hits END)
              + COALESCE((SELECT hits FROM starter_login_rate WHERE bucket = ? AND expires > ?), 0) * ? < ?
          ${existencePredicate}`,
    )
    .bind(...insertParams)
}

/**
 * Dual-dimension (subject + IP) sliding-window rate limit for admin control-plane endpoints.
 * Prefers Cloudflare native Rate Limiting binding (0 D1 RTT), falling back to atomic D1 `starter_login_rate`.
 */
export async function enforceAdminRateLimit(options: {
  readonly db: AdminDatabase
  readonly env: AdminControlPlaneEnv & RateLimitEnv
  readonly request: Request
  readonly bucket: AdminRateLimitBucketSpec
  readonly subject: string
  readonly subjectLimitOverride?: number
  readonly nowEpoch: number
  readonly keyValidityGuard?: { readonly keyHash: string }
}): Promise<void> {
  const { db, env, request, bucket, subject, nowEpoch, keyValidityGuard } = options
  const subjectLimit = Math.max(1, Math.min(bucket.subjectLimit, options.subjectLimitOverride ?? bucket.subjectLimit))
  const ip = extractClientIp(request)

  const binding = selectRateLimitBinding(env, bucket.scope)
  if (binding && typeof binding.limit === 'function') {
    const [subRes, ipRes] = await Promise.all([
      binding.limit({ key: `${bucket.scope}:sub:${subject}` }),
      binding.limit({ key: `${bucket.scope}:ip:${ip}` }),
    ])
    if (!subRes.success || !ipRes.success) {
      throw new AdminOperationError('rate_limited', 'Too many admin requests; retry later.', 429, {
        retryAfter: bucket.windowSeconds,
      })
    }
    // Even when a global Cloudflare Rate Limiter binding succeeds, enforce tighter per-agent caps via D1.
    if (options.subjectLimitOverride !== undefined && subjectLimit < bucket.subjectLimit) {
      const secret = typeof env.COMMERCE_AUTH_SECRET === 'string' ? env.COMMERCE_AUTH_SECRET : ''
      if (secret.length >= 32) {
        const capWindow = await prepareSlidingWindow(
          secret,
          `${bucket.scope}-cap`,
          'sub',
          subject,
          subjectLimit,
          bucket.windowSeconds,
          nowEpoch,
        )
        const capRes = await buildD1SlidingWindowStatement(db, capWindow, nowEpoch, keyValidityGuard).run()
        if ((capRes.meta?.changes ?? 0) === 0) {
          throw new AdminOperationError('rate_limited', 'Agent policy rate limit exceeded.', 429, {
            retryAfter: capWindow.retryAfter,
          })
        }
      }
    }
    return
  }

  const secret = typeof env.COMMERCE_AUTH_SECRET === 'string' ? env.COMMERCE_AUTH_SECRET : ''
  if (secret.length < 32) {
    throw new AdminOperationError('environment_unavailable', 'Rate limit secret unavailable.', 503)
  }

  const [subWindow, ipWindow] = await Promise.all([
    prepareSlidingWindow(secret, bucket.scope, 'sub', subject, subjectLimit, bucket.windowSeconds, nowEpoch),
    prepareSlidingWindow(secret, bucket.scope, 'ip', ip, bucket.ipLimit, bucket.windowSeconds, nowEpoch),
  ])

  const results = await db.batch([
    buildD1SlidingWindowStatement(db, subWindow, nowEpoch, keyValidityGuard),
    buildD1SlidingWindowStatement(db, ipWindow, nowEpoch),
  ])

  const subClaimed = readBatchChanges(results[0]) > 0
  const ipClaimed = readBatchChanges(results[1]) > 0

  if (!subClaimed) {
    if (ipClaimed) {
      await db
        .prepare('UPDATE starter_login_rate SET hits = MAX(0, hits - 1) WHERE bucket = ? AND hits > 0')
        .bind(ipWindow.currentBucket)
        .run()
        .catch(() => {})
    }
    throw new AdminOperationError('rate_limited', 'Rate limit exceeded for credential.', 429, {
      retryAfter: subWindow.retryAfter,
    })
  }
  if (!ipClaimed) {
    await db
      .prepare('UPDATE starter_login_rate SET hits = MAX(0, hits - 1) WHERE bucket = ? AND hits > 0')
      .bind(subWindow.currentBucket)
      .run()
      .catch(() => {})
    throw new AdminOperationError('rate_limited', 'Rate limit exceeded for client IP.', 429, {
      retryAfter: ipWindow.retryAfter,
    })
  }
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization')
  if (!header) return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match?.[1] ?? null
}

interface AgentKeyLookupRow {
  readonly keyId: string
  readonly agentId: string
  readonly keyPrefix: string
  readonly expiresAt: number | null
  readonly revokedAt: number | null
  readonly lastUsedAt: number | null
  readonly agentName: string
  readonly capabilitiesJson: string
  readonly policyJson: string
  readonly disabledAt: number | null
}

function scheduleLastUsedTouch(
  db: AdminDatabase,
  keyId: string,
  lastUsedAt: number | null,
  nowEpoch: number,
  waitUntil?: (promise: Promise<unknown>) => void,
): void {
  // Throttle last_used_at writes strictly to once per >60 seconds so read calls stay at <= 2 D1 RTTs.
  if (lastUsedAt !== null && nowEpoch - lastUsedAt <= LAST_USED_THROTTLE_SECONDS) {
    return
  }
  const threshold = nowEpoch - LAST_USED_THROTTLE_SECONDS
  const updatePromise = db
    .prepare(
      `UPDATE starter_admin_agent_keys
          SET last_used_at = ?
        WHERE id = ?
          AND (last_used_at IS NULL OR last_used_at < ?)`,
    )
    .bind(nowEpoch, keyId, threshold)
    .run()
    .catch(() => {})

  if (waitUntil) {
    waitUntil(updatePromise)
  } else {
    void updatePromise
  }
}

/**
 * Authenticates an `Authorization: Bearer a7s_adm_*` credential in a single D1 `db.batch()` round-trip (RTT #1):
 * - Enforces single-slot `starter_environment` isolation.
 * - Verifies hash-only key, active agent (not soft-disabled), non-revoked, non-expired.
 * - Folds read-bucket rate limiting into RTT #1 while guarding `key_hash` inserts with `WHERE EXISTS (valid active key)`
 *   so forged random Bearer tokens can NEVER bloat `starter_login_rate`.
 * - Throttles `last_used_at` updates (>60s) via `waitUntil`.
 */
export async function authenticateAdminAgent(
  request: Request,
  env: AdminControlPlaneEnv & RateLimitEnv,
  options: {
    readonly nowEpoch?: number
    readonly waitUntil?: (promise: Promise<unknown>) => void
    readonly foldReadRateLimit?: boolean
  } = {},
): Promise<AuthenticatedAdminAgent> {
  if (!isAdminAgentControlPlaneEnabled(env)) {
    throw new AdminOperationError('agent_control_plane_disabled', 'Admin Agent control plane is disabled.', 404)
  }

  const rawToken = extractBearerToken(request)
  if (!isValidAdminAgentKeyFormat(rawToken)) {
    throw new AdminOperationError('invalid_admin_key', 'Valid Bearer a7s_adm_ key is required.', 401)
  }

  const { db, environment, origin, secret } = validateEnvOriginAndMode(request, env)
  const nowEpoch = options.nowEpoch ?? Math.floor(Date.now() / 1000)
  const keyHash = await sha256Hex(rawToken)

  const foldRate = options.foldReadRateLimit === true
  const nativeBinding = foldRate ? selectRateLimitBinding(env, ADMIN_RATE_LIMIT_BUCKETS.agentRead.scope) : undefined

  if (foldRate && nativeBinding && typeof nativeBinding.limit === 'function') {
    const ip = extractClientIp(request)
    const [keyRes, ipRes] = await Promise.all([
      nativeBinding.limit({ key: `${ADMIN_RATE_LIMIT_BUCKETS.agentRead.scope}:key:${keyHash.slice(0, 16)}` }),
      nativeBinding.limit({ key: `${ADMIN_RATE_LIMIT_BUCKETS.agentRead.scope}:ip:${ip}` }),
    ])
    if (!keyRes.success || !ipRes.success) {
      throw new AdminOperationError('rate_limited', 'Rate limit exceeded.', 429, {
        retryAfter: ADMIN_RATE_LIMIT_BUCKETS.agentRead.windowSeconds,
      })
    }
  }

  const useFoldedD1Rate = foldRate && !nativeBinding
  let ipWindow: SlidingWindowParams | null = null
  let keyWindow: SlidingWindowParams | null = null

  const statements = [
    db.prepare('SELECT origin, mode FROM starter_environment WHERE slot = 1').bind(),
    db
      .prepare(
        `SELECT k.id AS keyId, k.agent_id AS agentId, k.key_prefix AS keyPrefix,
                k.expires_at AS expiresAt, k.revoked_at AS revokedAt, k.last_used_at AS lastUsedAt,
                a.name AS agentName, a.capabilities_json AS capabilitiesJson,
                a.policy_json AS policyJson, a.disabled_at AS disabledAt
           FROM starter_admin_agent_keys k
           JOIN starter_admin_agents a ON a.id = k.agent_id
          WHERE k.key_hash = ?
          LIMIT 1`,
      )
      .bind(keyHash),
  ]

  if (useFoldedD1Rate) {
    const bucket = ADMIN_RATE_LIMIT_BUCKETS.agentRead
    const ip = extractClientIp(request)
    ;[ipWindow, keyWindow] = await Promise.all([
      prepareSlidingWindow(secret, bucket.scope, 'ip', ip, bucket.ipLimit, bucket.windowSeconds, nowEpoch),
      prepareSlidingWindow(secret, bucket.scope, 'sub', keyHash, bucket.subjectLimit, bucket.windowSeconds, nowEpoch),
    ])
    statements.push(
      buildD1SlidingWindowStatement(db, ipWindow, nowEpoch),
      // Strictly gated by EXISTS(valid active key) so forged random tokens NEVER insert rows into starter_login_rate!
      buildD1SlidingWindowStatement(db, keyWindow, nowEpoch, { keyHash }),
    )
  }

  let batchResults: unknown[]
  try {
    batchResults = await db.batch(statements)
  } catch (error) {
    if (error instanceof Error && /no such table:\s*(?:main\.)?starter_admin_agent/i.test(error.message)) {
      throw new AdminOperationError('migration_required', 'Admin Agent tables (0010) are not migrated.', 503)
    }
    throw error
  }

  const envRow = readBatchFirst<{ origin: string; mode: string }>(batchResults[0])
  if (envRow?.origin !== origin || envRow.mode !== environment) {
    throw new AdminOperationError('environment_mismatch', 'Database environment binding mismatch.', 503)
  }

  // Enforce IP flood ceiling BEFORE revealing/checking revoked or disabled key state so stale keys cannot bypass IP limits.
  if (useFoldedD1Rate && ipWindow && readBatchChanges(batchResults[2]) === 0) {
    throw new AdminOperationError('rate_limited', 'Too many requests from client IP.', 429, {
      retryAfter: ipWindow.retryAfter,
    })
  }

  const keyRow = readBatchFirst<AgentKeyLookupRow>(batchResults[1])
  if (!keyRow) {
    throw new AdminOperationError('invalid_admin_key', 'Invalid or revoked Admin Agent key.', 401)
  }

  if (
    keyRow.revokedAt !== null ||
    keyRow.disabledAt !== null ||
    (keyRow.expiresAt !== null && keyRow.expiresAt <= nowEpoch)
  ) {
    throw new AdminOperationError('invalid_admin_key', 'Admin Agent key is revoked, expired, or agent is disabled.', 401)
  }

  if (useFoldedD1Rate && ipWindow && keyWindow) {
    const keyAllowed = readBatchChanges(batchResults[3]) > 0
    if (!keyAllowed) {
      throw new AdminOperationError('rate_limited', 'Admin Agent rate limit exceeded.', 429, {
        retryAfter: keyWindow.retryAfter,
      })
    }
  }

  const capabilities = parseStoredAgentCapabilities(keyRow.capabilitiesJson)
  const policy: AdminAgentPolicy = parseStoredAgentPolicy(keyRow.policyJson)

  // Enforce tighter per-agent read rate cap regardless of whether the global check used native bindings or D1.
  if (foldRate && policy.readRateLimitPerMin < ADMIN_RATE_LIMIT_BUCKETS.agentRead.subjectLimit) {
    const tighterWindow = await prepareSlidingWindow(
      secret,
      'admin-agent-read-cap',
      'sub',
      keyRow.keyId,
      policy.readRateLimitPerMin,
      60,
      nowEpoch,
    )
    const capRes = await buildD1SlidingWindowStatement(db, tighterWindow, nowEpoch).run()
    if ((capRes.meta?.changes ?? 0) === 0) {
      throw new AdminOperationError('rate_limited', 'Agent policy read rate limit exceeded.', 429, {
        retryAfter: tighterWindow.retryAfter,
      })
    }
  }

  scheduleLastUsedTouch(db, keyRow.keyId, keyRow.lastUsedAt, nowEpoch, options.waitUntil)

  return {
    principal: {
      kind: 'admin_agent',
      actorId: `agent:${keyRow.agentId}`,
      agentId: keyRow.agentId,
      keyId: keyRow.keyId,
      capabilities,
      policy,
    },
    agentName: keyRow.agentName,
    keyPrefix: keyRow.keyPrefix,
    db,
    environment,
    origin,
  }
}

/**
 * Registers the `a7s_adm_*` Bearer authenticator with `template/src/admin/auth.ts`
 * while preserving strict zero-fallback semantics (invalid Authorization never falls back to cookies).
 */
export function installAdminAgentAuthenticator(): void {
  registerAdminAgentAuthenticator(async (request: Request, env: AdminEnv) => {
    try {
      const authenticated = await authenticateAdminAgent(
        request,
        env as unknown as AdminControlPlaneEnv & RateLimitEnv,
        { foldReadRateLimit: false },
      )
      return authenticated.principal
    } catch {
      return null
    }
  })
}

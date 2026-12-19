import { bytes, CommerceError, now, token } from './db.ts'

export type OidcJwk = JsonWebKey & { kid: string; alg?: string; use?: string }

interface JwksCacheEntry {
  keys: OidcJwk[]
  expiresAt: number
  fetchedAt: number
}

function parseCacheControlMaxAge(header: string | null): number {
  if (!header) return 300
  const match = /(?:^|,)\s*max-age=(\d+)/i.exec(header)
  const parsed = match ? Number(match[1]) : 300
  if (!Number.isSafeInteger(parsed)) return 300
  return Math.max(60, Math.min(parsed, 3600))
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function encodeBase64Url(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

/**
 * Reusable Web Crypto JWKS cache supporting Cache-Control TTL and single forced refresh on kid rotation.
 */
export class JwksCache {
  private readonly jwksUri: string
  private entry: JwksCacheEntry | null = null
  private inflight: Promise<OidcJwk[]> | null = null
  private lastForcedRefreshAt = 0

  constructor(jwksUri: string) {
    this.jwksUri = jwksUri
  }

  clear(): void {
    this.entry = null
    this.inflight = null
    this.lastForcedRefreshAt = 0
  }

  async fetchKeys(forceRefresh = false, currentEpoch = now()): Promise<OidcJwk[]> {
    if (!forceRefresh && this.entry && currentEpoch < this.entry.expiresAt) {
      return this.entry.keys
    }
    if (forceRefresh && this.entry && currentEpoch - this.lastForcedRefreshAt < 30) {
      return this.entry.keys
    }
    if (this.inflight) {
      return this.inflight
    }
    const work = (async () => {
      if (forceRefresh) this.lastForcedRefreshAt = currentEpoch
      const response = await fetch(this.jwksUri, {
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) throw new CommerceError('invalid_link', 401)
      const payload = (await response.json()) as { keys?: OidcJwk[] }
      if (!Array.isArray(payload.keys)) throw new CommerceError('invalid_link', 401)
      const ttl = parseCacheControlMaxAge(response.headers.get('Cache-Control'))
      this.entry = {
        keys: payload.keys,
        expiresAt: currentEpoch + ttl,
        fetchedAt: currentEpoch,
      }
      return this.entry.keys
    })().finally(() => {
      if (this.inflight === work) this.inflight = null
    })
    this.inflight = work
    return work
  }

  async resolveSigningKey(kid: string, alg: 'RS256' = 'RS256'): Promise<OidcJwk | undefined> {
    const match = (keys: OidcJwk[]) =>
      keys.find(k => k.kid === kid && k.kty === 'RSA' && (!k.use || k.use === 'sig') && (!k.alg || k.alg === alg))
    const cached = await this.fetchKeys(false)
    const hit = match(cached)
    if (hit) return hit
    const refreshed = await this.fetchKeys(true)
    return match(refreshed)
  }
}

export interface PkcePair {
  readonly verifier: string
  readonly challenge: string
  readonly method: 'S256'
}

export async function generatePkcePair(customVerifier?: string): Promise<PkcePair> {
  const verifier = customVerifier ?? token()
  const digestBuf = await crypto.subtle.digest('SHA-256', bytes(verifier))
  return {
    verifier,
    challenge: encodeBase64Url(digestBuf),
    method: 'S256',
  }
}

export interface OidcAuthorizeParams {
  readonly authorizationEndpoint: string
  readonly clientId: string
  readonly redirectUri: string
  readonly state: string
  readonly nonce: string
  readonly pkce: PkcePair
  readonly scope?: string
  readonly prompt?: string
  readonly loginHint?: string
  readonly extraParams?: Record<string, string>
}

export function buildOidcAuthorizeUrl(params: OidcAuthorizeParams): string {
  const url = new URL(params.authorizationEndpoint)
  const search: Record<string, string> = {
    response_type: 'code',
    scope: params.scope ?? 'openid email',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    nonce: params.nonce,
    code_challenge: params.pkce.challenge,
    code_challenge_method: params.pkce.method,
    ...(params.prompt ? { prompt: params.prompt } : {}),
    ...(params.loginHint ? { login_hint: params.loginHint } : {}),
    ...(params.extraParams ?? {}),
  }
  url.search = new URLSearchParams(search).toString()
  return url.href
}

export interface VerifyOidcIdTokenOptions {
  readonly idToken: unknown
  readonly jwks: JwksCache
  readonly validIssuers: readonly string[]
  readonly clientId: string
  readonly expectedNonce?: string
  readonly requireVerifiedEmail?: boolean
  readonly maxIssuedAgeSeconds?: number
}

export interface VerifiedOidcIdentity {
  readonly sub: string
  readonly email?: string
  readonly emailVerified: boolean
  readonly name?: string
  readonly picture?: string
}

/**
 * Verifies an RS256 OIDC ID token using Web Crypto and strict claim checks.
 */
export async function verifyOidcIdToken(options: VerifyOidcIdTokenOptions): Promise<VerifiedOidcIdentity> {
  const fail = () => new CommerceError('invalid_link', 401)
  if (typeof options.idToken !== 'string' || options.idToken.length > 16384) throw fail()
  const segments = options.idToken.split('.')
  if (segments.length !== 3) throw fail()
  const [headerSeg, bodySeg, sigSeg] = segments

  let header: Record<string, unknown>
  let claims: Record<string, unknown>
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    header = JSON.parse(decoder.decode(decodeBase64Url(headerSeg))) as Record<string, unknown>
    claims = JSON.parse(decoder.decode(decodeBase64Url(bodySeg))) as Record<string, unknown>
  } catch {
    throw fail()
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.crit !== undefined) {
    throw fail()
  }
  const jwk = await options.jwks.resolveSigningKey(header.kid, 'RS256')
  if (!jwk) throw fail()

  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  const cryptoKey = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify'])
  const validSig = await crypto.subtle.verify(algorithm, cryptoKey, decodeBase64Url(sigSeg), bytes(`${headerSeg}.${bodySeg}`))
  if (!validSig) throw fail()

  const current = now()
  const maxAge = options.maxIssuedAgeSeconds ?? 660
  const iss = claims.iss
  const sub = claims.sub
  const aud = claims.aud
  const azp = claims.azp
  const exp = claims.exp
  const iat = claims.iat
  const nonce = claims.nonce
  const emailVerified = claims.email_verified === true
  const audMatches = Array.isArray(aud) ? aud.includes(options.clientId) : aud === options.clientId

  if (
    typeof iss !== 'string' ||
    !options.validIssuers.includes(iss) ||
    !audMatches ||
    (azp !== undefined && azp !== options.clientId) ||
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp) ||
    exp <= current ||
    typeof iat !== 'number' ||
    !Number.isSafeInteger(iat) ||
    iat > current + 60 ||
    iat < current - maxAge ||
    typeof sub !== 'string' ||
    !sub ||
    sub.length > 255
  ) {
    throw fail()
  }
  if (options.requireVerifiedEmail !== false && !emailVerified) throw fail()
  if (options.expectedNonce !== undefined && nonce !== options.expectedNonce) throw fail()

  return {
    sub,
    email: typeof claims.email === 'string' ? claims.email : undefined,
    emailVerified,
    name: typeof claims.name === 'string' ? claims.name : undefined,
    picture: typeof claims.picture === 'string' ? claims.picture : undefined,
  }
}

export async function exchangeOidcCode(params: {
  readonly tokenEndpoint: string
  readonly code: string
  readonly clientId: string
  readonly clientSecret: string
  readonly redirectUri: string
  readonly codeVerifier: string
}): Promise<{ idToken?: string; accessToken?: string }> {
  const response = await fetch(params.tokenEndpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    }),
  })
  if (!response.ok) throw new CommerceError('invalid_link', 401)
  const payload = (await response.json()) as { id_token?: unknown; access_token?: unknown }
  return {
    idToken: typeof payload.id_token === 'string' ? payload.id_token : undefined,
    accessToken: typeof payload.access_token === 'string' ? payload.access_token : undefined,
  }
}

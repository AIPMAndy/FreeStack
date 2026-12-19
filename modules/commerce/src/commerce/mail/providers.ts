import { CommerceError } from '../db.ts'
import type { MailChannel, MailEnv, MailMessage, MailProvider } from './types.ts'

const CF_ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i

export function parseFromHeader(rawFrom: string): { address: string; name?: string } {
  const cleaned = rawFrom.replace(/[\r\n]+/g, ' ').trim()
  const angleMatch = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(cleaned)
  if (angleMatch) {
    const rawName = (angleMatch[1] ?? '').trim().replace(/^"(.*)"$/, '$1').trim()
    const address = (angleMatch[2] ?? '').trim()
    return rawName ? { address, name: rawName } : { address }
  }
  return { address: cleaned }
}

export function cloudflareMailProvider(
  binding: NonNullable<MailEnv['COMMERCE_EMAIL']>,
): MailProvider {
  return {
    channel: 'cloudflare',
    async send(message: MailMessage) {
      await binding.send(message)
    },
  }
}

export function cloudflareRestMailProvider(
  accountId: string,
  apiToken: string,
  fetcher: typeof fetch = fetch,
): MailProvider {
  const normalizedAccountId = accountId.trim()
  const normalizedToken = apiToken.trim()
  if (!CF_ACCOUNT_ID_RE.test(normalizedAccountId) || !normalizedToken) {
    throw new CommerceError('mail_provider_misconfigured', 503)
  }
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${normalizedAccountId}/email/sending/send`
  return {
    channel: 'cloudflare_rest',
    async send(message: MailMessage) {
      const toAddress = message.to.replace(/[\r\n]+/g, '').trim()
      const response = await fetcher(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: 'Bearer ' + normalizedToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: parseFromHeader(message.from),
          to: { address: toAddress },
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        }),
      })
      if (!response.ok) {
        throw new CommerceError('mail_unavailable', 503)
      }
      let payload: { success?: unknown } | null = null
      try {
        payload = (await response.json()) as { success?: unknown }
      } catch {
        throw new CommerceError('mail_unavailable', 503)
      }
      if (payload?.success !== true) {
        throw new CommerceError('mail_unavailable', 503)
      }
    },
  }
}

export function resendMailProvider(apiKey: string, fetcher: typeof fetch = fetch): MailProvider {
  return {
    channel: 'resend',
    async send(message: MailMessage) {
      const response = await fetcher('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: message.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        }),
      })
      if (!response.ok) {
        throw new CommerceError('mail_unavailable', 503)
      }
    },
  }
}

const PRIVATE_RELAY_HOST_PATTERNS: readonly RegExp[] = [
  /^localhost$/i,
  /^metadata\.goog$/i,
  /\.metadata\.goog$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
]

function isPrivateOrReservedIpv4(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return true
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) return true
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true
  if (a === 203 && b === 0 && c === 113) return true
  return false
}

function parseIpv4Quad(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p))) return null
  const nums = parts.map(Number) as [number, number, number, number]
  return nums.some(n => n < 0 || n > 255) ? null : nums
}

function parseIpv6Hextets(rawHost: string): number[] | null {
  const host = rawHost.split('%')[0] ?? rawHost
  if (!host || host.includes(':::')) return null
  const halves = host.split('::')
  if (halves.length > 2) return null
  const parsePart = (part: string): number[] | null => {
    if (!part) return []
    const tokens = part.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null
        const quad = parseIpv4Quad(token)
        if (!quad) return null
        out.push((quad[0] << 8) | quad[1], (quad[2] << 8) | quad[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(token)) return null
        out.push(Number.parseInt(token, 16))
      }
    }
    return out
  }
  const left = parsePart(halves[0]!)
  if (!left) return null
  if (halves.length === 1) return left.length === 8 ? left : null
  const right = parsePart(halves[1]!)
  if (!right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function isPrivateOrReservedHost(host: string): boolean {
  if (!host || host.includes('..')) return true
  if (PRIVATE_RELAY_HOST_PATTERNS.some(pattern => pattern.test(host))) return true
  if (host.includes(':')) {
    const h = parseIpv6Hextets(host)
    if (!h) return true
    if (h.every(v => v === 0)) return true
    if (h.slice(0, 7).every(v => v === 0) && h[7] === 1) return true
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
      return isPrivateOrReservedIpv4((h[6]! >> 8) & 0xff, h[6]! & 0xff, (h[7]! >> 8) & 0xff, h[7]! & 0xff)
    }
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return true
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      return isPrivateOrReservedIpv4((h[6]! >> 8) & 0xff, h[6]! & 0xff, (h[7]! >> 8) & 0xff, h[7]! & 0xff)
    }
    if (h[0] === 0x2002) {
      return isPrivateOrReservedIpv4((h[1]! >> 8) & 0xff, h[1]! & 0xff, (h[2]! >> 8) & 0xff, h[2]! & 0xff)
    }
    if ((h[0]! & 0xffc0) === 0xfe80 || (h[0]! & 0xffc0) === 0xfec0) return true
    if ((h[0]! & 0xfe00) === 0xfc00 || (h[0]! & 0xff00) === 0xff00) return true
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true
    return false
  }
  const ipv4 = parseIpv4Quad(host)
  if (ipv4) return isPrivateOrReservedIpv4(ipv4[0], ipv4[1], ipv4[2], ipv4[3])
  return !host.includes('.')
}

function validRelayUrl(raw: string, mode?: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new CommerceError('mail_provider_misconfigured', 503)
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  const localLoopback = mode === 'test' && url.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1')
  if ((url.protocol !== 'https:' && !localLoopback) || url.username || url.password) {
    throw new CommerceError('mail_provider_misconfigured', 503)
  }
  if (!localLoopback && isPrivateOrReservedHost(host)) {
    throw new CommerceError('mail_provider_misconfigured', 503)
  }
  return url.href
}

export function smtpRelayMailProvider(
  relayUrl: string,
  token?: string,
  mode?: string,
  fetcher: typeof fetch = fetch,
): MailProvider {
  const endpoint = validRelayUrl(relayUrl, mode)
  return {
    channel: 'smtp_relay',
    async send(message: MailMessage) {
      const response = await fetcher(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: JSON.stringify({
          from: message.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        }),
      })
      if (!response.ok) {
        throw new CommerceError('mail_unavailable', 503)
      }
    },
  }
}

function buildCloudflareRestProvider(env: MailEnv, fetcher: typeof fetch): MailProvider | null {
  const accountId = env.COMMERCE_CF_EMAIL_ACCOUNT_ID?.trim()
  const apiToken = env.COMMERCE_CF_EMAIL_API_TOKEN?.trim()
  if (!accountId || !apiToken) return null
  return cloudflareRestMailProvider(accountId, apiToken, fetcher)
}

export function resolveMailProvider(env: MailEnv, fetcher: typeof fetch = fetch): MailProvider | null {
  const from = env.COMMERCE_EMAIL_FROM?.trim()
  if (!from) return null
  const requested = env.COMMERCE_MAIL_PROVIDER?.trim().toLowerCase() as MailChannel | '' | undefined

  if (requested) {
    if (requested === 'cloudflare') {
      if (env.COMMERCE_EMAIL) return cloudflareMailProvider(env.COMMERCE_EMAIL)
      const restFallback = buildCloudflareRestProvider(env, fetcher)
      if (restFallback) return restFallback
      throw new CommerceError('mail_provider_misconfigured', 503)
    }
    if (requested === 'cloudflare_rest') {
      const rest = buildCloudflareRestProvider(env, fetcher)
      if (!rest) throw new CommerceError('mail_provider_misconfigured', 503)
      return rest
    }
    if (requested === 'resend') {
      const key = env.COMMERCE_RESEND_API_KEY?.trim()
      if (!key) throw new CommerceError('mail_provider_misconfigured', 503)
      return resendMailProvider(key, fetcher)
    }
    if (requested === 'smtp_relay') {
      const url = env.COMMERCE_SMTP_RELAY_URL?.trim()
      if (!url) throw new CommerceError('mail_provider_misconfigured', 503)
      return smtpRelayMailProvider(url, env.COMMERCE_SMTP_RELAY_TOKEN?.trim(), env.COMMERCE_MODE, fetcher)
    }
    throw new CommerceError('mail_provider_misconfigured', 503)
  }

  if (env.COMMERCE_EMAIL) return cloudflareMailProvider(env.COMMERCE_EMAIL)
  const restAuto = buildCloudflareRestProvider(env, fetcher)
  if (restAuto) return restAuto
  if (env.COMMERCE_RESEND_API_KEY?.trim()) return resendMailProvider(env.COMMERCE_RESEND_API_KEY.trim(), fetcher)
  if (env.COMMERCE_SMTP_RELAY_URL?.trim()) {
    return smtpRelayMailProvider(env.COMMERCE_SMTP_RELAY_URL.trim(), env.COMMERCE_SMTP_RELAY_TOKEN?.trim(), env.COMMERCE_MODE, fetcher)
  }
  return null
}

function candidateMailProviders(env: MailEnv, fetcher: typeof fetch): MailProvider[] {
  const from = env.COMMERCE_EMAIL_FROM?.trim()
  if (!from) return []
  const providers: MailProvider[] = []
  const add = (channel: MailChannel, build: () => MailProvider | null) => {
    if (providers.some(existing => existing.channel === channel)) return
    try {
      const built = build()
      if (built && !providers.some(existing => existing.channel === built.channel)) providers.push(built)
    } catch {
      // A misconfigured fallback channel must not block other configured channels.
    }
  }

  try {
    const primary = resolveMailProvider(env, fetcher)
    if (primary) add(primary.channel, () => primary)
  } catch {
    // Fall through to other explicitly configured backup channels.
  }
  add('cloudflare', () => (env.COMMERCE_EMAIL ? cloudflareMailProvider(env.COMMERCE_EMAIL) : null))
  add('cloudflare_rest', () => buildCloudflareRestProvider(env, fetcher))
  add('resend', () => {
    const key = env.COMMERCE_RESEND_API_KEY?.trim()
    return key ? resendMailProvider(key, fetcher) : null
  })
  add('smtp_relay', () => {
    const url = env.COMMERCE_SMTP_RELAY_URL?.trim()
    return url ? smtpRelayMailProvider(url, env.COMMERCE_SMTP_RELAY_TOKEN?.trim(), env.COMMERCE_MODE, fetcher) : null
  })
  return providers
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * Delivers a transactional mail with short 200 ms backoff retries on the primary
 * channel, then automatically fails over to other configured backup channels.
 * Never throws; callers decide the anti-enumeration response policy.
 */
export async function sendMailWithFallback(
  env: MailEnv,
  message: MailMessage,
  options: {
    fetcher?: typeof fetch
    maxRetries?: number
    retryDelayMs?: number
    sleep?: (ms: number) => Promise<void>
  } = {},
): Promise<{ delivered: boolean; channel?: MailChannel; attempts: number }> {
  const fetcher = options.fetcher ?? globalThis.fetch
  const providers = candidateMailProviders(env, fetcher)
  if (providers.length === 0) return { delivered: false, attempts: 0 }
  const maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 2))
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 200)
  const sleep = options.sleep ?? defaultSleep
  let attempts = 0
  let lastChannel: MailChannel | undefined

  for (let index = 0; index < providers.length; index += 1) {
    const provider = providers[index]!
    lastChannel = provider.channel
    const retriesForChannel = index === 0 ? maxRetries : Math.min(1, maxRetries)
    for (let attempt = 0; attempt <= retriesForChannel; attempt += 1) {
      if (attempt > 0) await sleep(retryDelayMs)
      attempts += 1
      try {
        await provider.send(message)
        return { delivered: true, channel: provider.channel, attempts }
      } catch {
        // Retry the same channel after short backoff, or fail over to the next provider.
      }
    }
  }
  return { delivered: false, channel: lastChannel, attempts }
}

export function mailEnabled(env: MailEnv): boolean {
  try {
    return resolveMailProvider(env) !== null
  } catch {
    return false
  }
}

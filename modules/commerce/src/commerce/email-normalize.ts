import { bytes, CommerceError, hex } from './db.ts'

/** Domains folded to canonical gmail.com with dots and +tags removed. */
export const GMAIL_CANON_DOMAINS: ReadonlySet<string> = new Set(['gmail.com', 'googlemail.com'])

/** Domains whose +tags are stripped (dots preserved) for canonical identity hashing. */
export const PLUS_TAG_DOMAINS: ReadonlySet<string> = new Set([
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'fastmail.com',
  'proton.me',
  'protonmail.com',
])

/**
 * Built-in high-frequency disposable / temporary email domain blocklist.
 * Only suppresses free signup bonuses and welcome credits; NEVER blocks paid checkout.
 */
export const DEFAULT_DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  '10minutemail.com',
  '10minutemail.net',
  '24mail.chacuo.net',
  'anonbox.net',
  'burnermail.io',
  'crazymailing.com',
  'discard.email',
  'disposablemail.com',
  'dispostable.com',
  'emailondeck.com',
  'fakeinbox.com',
  'fakemail.net',
  'fakemailgenerator.com',
  'fastacura.com',
  'getnada.com',
  'ghosttexter.de',
  'grr.la',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'inboxkitten.com',
  'kirmail.com',
  'linshiyouxiang.net',
  'mailcatch.com',
  'maildrop.cc',
  'mailexpire.com',
  'mailforspam.com',
  'mailinator.com',
  'mailinator.net',
  'mailinator.org',
  'mailnesia.com',
  'mintemail.com',
  'moakt.com',
  'mohmal.com',
  'pokemail.net',
  'sharklasers.com',
  'spam4.me',
  'spambog.com',
  'spambog.de',
  'spambog.ru',
  'spambox.us',
  'spamgourmet.com',
  'spammotel.com',
  'temp-mail.org',
  'tempail.com',
  'tempmail.com',
  'tempmail.net',
  'tempmailaddress.com',
  'tempr.email',
  'tmailinator.com',
  'tmpmail.net',
  'tmpmail.org',
  'trashmail.com',
  'trashmail.me',
  'trashmail.net',
  'trashmail.org',
  'wegwerfmail.de',
  'wegwerfmail.net',
  'wegwerfmail.org',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
])

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const LOCAL_PART_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/

export interface NormalizedEmail {
  /** Trimmed address with original local-part casing and lowercased domain (safe recipient address). */
  deliveryEmail: string
  /** Trimmed address with lowercase local-part + domain and whitelist-only dot/plus folding. */
  canonicalEmail: string
  domain: string
  canonicalDomain: string
}

export function parseBlockedEmailDomains(raw?: string | readonly string[] | null): string[] {
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,;]+/) : []
  const out = new Set<string>()
  for (const entry of parts) {
    if (typeof entry !== 'string') continue
    const domain = entry.trim().toLowerCase().replace(/^@+/, '').replace(/\.$/, '')
    if (!domain || domain.length < 3 || domain.length > 253) continue
    const labels = domain.split('.')
    if (labels.length < 2 || !labels.every(label => DOMAIN_LABEL.test(label))) continue
    out.add(domain)
  }
  return [...out]
}

export function isDisposableEmailDomain(domain: string, blockedDomains?: string | readonly string[] | null): boolean {
  const normalized = domain.trim().toLowerCase().replace(/\.$/, '')
  if (!normalized) return false
  const extra = parseBlockedEmailDomains(blockedDomains)
  const all = extra.length ? [...DEFAULT_DISPOSABLE_EMAIL_DOMAINS, ...extra] : DEFAULT_DISPOSABLE_EMAIL_DOMAINS
  for (const candidate of all) {
    if (normalized === candidate || normalized.endsWith('.' + candidate)) return true
  }
  return false
}

function punycodeDomain(rawDomain: string): string {
  let domain = rawDomain.trim().toLowerCase().replace(/\.+$/, '')
  if (!domain) throw new CommerceError('invalid_email')
  if (/[^\x20-\x7e]/.test(domain)) {
    try {
      domain = new URL('https://' + domain).hostname.toLowerCase()
    } catch {
      throw new CommerceError('invalid_email')
    }
  }
  if (domain.length < 3 || domain.length > 253) throw new CommerceError('invalid_email')
  const labels = domain.split('.')
  if (labels.length < 2 || !labels.every(label => DOMAIN_LABEL.test(label))) {
    throw new CommerceError('invalid_email')
  }
  return domain
}

export function normalizeEmail(input: unknown): NormalizedEmail {
  if (typeof input !== 'string') throw new CommerceError('invalid_email')
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > 254 || trimmed.includes(' ')) throw new CommerceError('invalid_email')
  const firstAt = trimmed.indexOf('@')
  const lastAt = trimmed.lastIndexOf('@')
  if (firstAt <= 0 || firstAt !== lastAt) throw new CommerceError('invalid_email')
  const rawLocal = trimmed.slice(0, lastAt)
  if (rawLocal.length > 64 || !LOCAL_PART_RE.test(rawLocal) || rawLocal.startsWith('.') || rawLocal.endsWith('.') || rawLocal.includes('..')) {
    throw new CommerceError('invalid_email')
  }
  const domain = punycodeDomain(trimmed.slice(lastAt + 1))
  const deliveryEmail = rawLocal + '@' + domain
  const localLower = rawLocal.toLowerCase()
  if (GMAIL_CANON_DOMAINS.has(domain)) {
    const baseLocal = localLower.split('+')[0]!.replaceAll('.', '')
    if (!baseLocal) throw new CommerceError('invalid_email')
    return {
      deliveryEmail,
      canonicalEmail: baseLocal + '@gmail.com',
      domain,
      canonicalDomain: 'gmail.com',
    }
  }
  if (PLUS_TAG_DOMAINS.has(domain)) {
    const baseLocal = localLower.split('+')[0]!
    if (!baseLocal) throw new CommerceError('invalid_email')
    return {
      deliveryEmail,
      canonicalEmail: baseLocal + '@' + domain,
      domain,
      canonicalDomain: domain,
    }
  }
  return {
    deliveryEmail,
    canonicalEmail: localLower + '@' + domain,
    domain,
    canonicalDomain: domain,
  }
}

/** Canonical irreversible HMAC subject hash for aliases and single-claim benefit locks. */
export async function canonicalEmailHash(secret: string, email: string | NormalizedEmail): Promise<string> {
  const canonical = typeof email === 'string' ? normalizeEmail(email).canonicalEmail : email.canonicalEmail
  const key = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, bytes('email:' + canonical))
  return hex(sig)
}

export interface EmailNormalizationPreview {
  valid: boolean
  error?: string
  deliveryEmail: string | null
  canonicalEmail: string | null
  domain: string | null
  canonicalDomain: string | null
  isDisposable: boolean
  blockedForBonus: boolean
  bonusReason: string | null
  foldedGoogle: boolean
  strippedPlusTag: boolean
}

/**
 * Pure preview helper for the Admin settings test bar and admin user anti-abuse diagnostics.
 * Never throws on invalid input; never exposes HMAC secrets.
 */
export function previewEmailNormalization(
  email: unknown,
  blockedDomains?: string | readonly string[] | null,
): EmailNormalizationPreview {
  try {
    const normalized = normalizeEmail(email)
    const disposable = isDisposableEmailDomain(normalized.domain, blockedDomains)
    const foldedGoogle = GMAIL_CANON_DOMAINS.has(normalized.domain)
    const strippedPlusTag = normalized.deliveryEmail.split('@')[0]!.includes('+') &&
      (foldedGoogle || PLUS_TAG_DOMAINS.has(normalized.domain))
    return {
      valid: true,
      deliveryEmail: normalized.deliveryEmail,
      canonicalEmail: normalized.canonicalEmail,
      domain: normalized.domain,
      canonicalDomain: normalized.canonicalDomain,
      isDisposable: disposable,
      blockedForBonus: disposable,
      bonusReason: disposable ? 'disposable_domain' : null,
      foldedGoogle,
      strippedPlusTag,
    }
  } catch {
    return {
      valid: false,
      error: 'invalid_email',
      deliveryEmail: null,
      canonicalEmail: null,
      domain: null,
      canonicalDomain: null,
      isDisposable: false,
      blockedForBonus: true,
      bonusReason: 'invalid_email',
      foldedGoogle: false,
      strippedPlusTag: false,
    }
  }
}

/** True when email alias normalization feature flag is enabled (defaults to 'true'). */
export function emailAliasNormalizationEnabled(env: { EMAIL_ALIAS_NORMALIZATION_ENABLED?: string }): boolean {
  return env.EMAIL_ALIAS_NORMALIZATION_ENABLED !== 'false'
}

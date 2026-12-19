export type EmbedProviderKind = 'crisp' | 'tawk' | 'intercom' | 'a7s_site_key' | 'ga4'

const EMBED_PATTERNS: Record<EmbedProviderKind, RegExp> = {
  // Crisp website UUID (standard 36-char lowercase hex UUID)
  crisp: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  // Tawk.to `<propertyId>/<widgetId>`
  tawk: /^[0-9a-f]{24}\/[a-z0-9]{8,24}$/i,
  // Intercom app ID
  intercom: /^[a-z0-9]{6,16}$/i,
  // A7s Analytics site key (`s_...`)
  a7s_site_key: /^s_[a-z0-9_-]{4,80}$/i,
  // Google Analytics 4 measurement ID (`G-XXXXXXXXXX`)
  ga4: /^G-[A-Z0-9]{6,16}$/,
}

/**
 * Strictly validates third-party embed identifiers against allowlisted formats before
 * rendering into HTML or script attributes, preventing DOM/script XSS injection.
 */
export function safeEmbedSetting(kind: EmbedProviderKind, value: unknown): string | null {
  if (typeof kind !== 'string' || !Object.hasOwn(EMBED_PATTERNS, kind)) return null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || /[\s"'<>`\\]/.test(trimmed)) return null
  return EMBED_PATTERNS[kind].test(trimmed) ? trimmed : null
}

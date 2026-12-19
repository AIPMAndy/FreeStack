/**
 * Baseline HTTP response hardening applied at the outermost Worker boundary.
 *
 * Only missing headers are filled, so stricter route-specific policies (such as
 * `X-Frame-Options: DENY` on `/admin`, immutable asset caching, or custom
 * Content-Security-Policy directives) are always preserved. Response bodies
 * stream straight through without buffering.
 */
export const BASELINE_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "frame-ancestors 'self'",
})

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

export function withBaselineSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(BASELINE_SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value)
  }
  const body = NULL_BODY_STATUSES.has(response.status) || response.status === 101 ? null : response.body
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/**
 * Safe to render inline inside a browser origin. Active document formats such
 * as SVG, HTML, XHTML, and XML are intentionally excluded and forced to download.
 */
export const SAFE_INLINE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'application/pdf',
])

// Passive audio/video/text formats used by first-party media players. Never
// includes active document formats (SVG, HTML, XML).
const PASSIVE_MEDIA_MIME_TYPES: ReadonlySet<string> = new Set([
  'video/mp4',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'text/plain',
  'text/vtt',
])

const NEVER_INLINE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'application/xml',
  'text/xml',
])

export function baseMimeType(mime?: string | null): string {
  return (mime ?? '').split(';', 1)[0]!.trim().toLowerCase()
}

export function isInlineSafeMime(mime?: string | null, options?: { allowPassiveMedia?: boolean }): boolean {
  const base = baseMimeType(mime)
  if (!base || NEVER_INLINE_MIME_TYPES.has(base)) return false
  if (SAFE_INLINE_MIME_TYPES.has(base)) return true
  return options?.allowPassiveMedia === true && PASSIVE_MEDIA_MIME_TYPES.has(base)
}

function safeFilenamePart(filename: string | undefined, fallbackExt: string): string {
  const clean = (filename || `file.${fallbackExt}`)
    .replace(/[\r\n"\\]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .slice(0, 120)
  return clean || `file.${fallbackExt}`
}

export function contentDispositionForMime(
  mime?: string | null,
  filename?: string,
  options?: { allowPassiveMedia?: boolean; download?: boolean },
): string {
  const activeExtension = /\.(?:svg|html?|xml)$/i.test(filename ?? '')
  const mode = !options?.download && !activeExtension && isInlineSafeMime(mime, options) ? 'inline' : 'attachment'
  const fallbackExt = mode === 'inline' ? 'pdf' : 'bin'
  return `${mode}; filename="${safeFilenamePart(filename, fallbackExt)}"`
}

/**
 * Standard headers for serving an R2/stored object with safe disposition and
 * MIME sniffing disabled.
 */
export function safeStoredObjectHeaders(
  mime: string | undefined | null,
  filename: string | undefined,
  options?: { inlineAllowed?: boolean; cacheControl?: string; allowPassiveMedia?: boolean },
): Record<string, string> {
  const disposition = options?.inlineAllowed === false
    ? `attachment; filename="${safeFilenamePart(filename, 'bin')}"`
    : contentDispositionForMime(mime, filename, { allowPassiveMedia: options?.allowPassiveMedia })
  return {
    'Content-Type': baseMimeType(mime) || 'application/octet-stream',
    'Content-Disposition': disposition,
    'Cache-Control': options?.cacheControl ?? 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  }
}

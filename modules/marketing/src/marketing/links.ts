import type { Locale } from '../i18n'

export { Link } from '@tanstack/react-router'

// Restrict intent preloading to public marketing pages. Studio and account
// links still cross a full document boundary, including custom studio paths.
export function marketingLinkProps(locale: Locale, search: { source?: string } = {}) {
  return { search: { ...search, lang: locale }, preload: 'intent' } as const
}

export type BlogVariantStatus = 'published' | 'draft' | 'archived'

export const BLOG_LOCALE_PRIORITY = ['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt'] as const

export function normalizeBlogLocale(value: unknown): string {
  return parseBlogLocale(value) ?? 'en'
}

export function parseBlogLocale(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim().toLowerCase().split('-')[0] ?? ''
  return (BLOG_LOCALE_PRIORITY as readonly string[]).includes(key) ? key : undefined
}

/**
 * Deterministically selects one candidate for a locale: exact locale first,
 * then default locale, then fixed site language priority (never timestamps or scan order).
 */
export function resolveBestLocaleVariant<T extends { lang: string }>(
  candidates: readonly T[],
  activeLocale: string,
  defaultLocale = 'en',
): T | undefined {
  if (candidates.length === 0) return undefined
  const active = normalizeBlogLocale(activeLocale)
  const fallback = normalizeBlogLocale(defaultLocale)
  const byLang = new Map<string, T>()
  for (const candidate of candidates) {
    const lang = normalizeBlogLocale(candidate.lang)
    if (!byLang.has(lang)) byLang.set(lang, candidate)
  }
  if (byLang.has(active)) return byLang.get(active)
  if (byLang.has(fallback)) return byLang.get(fallback)
  for (const code of BLOG_LOCALE_PRIORITY) {
    if (byLang.has(code)) return byLang.get(code)
  }
  return candidates[0]
}

export function formatReadingTime(minutes: number, locale = 'en'): string {
  const m = Math.max(1, Math.round(minutes))
  switch (locale.toLowerCase()) {
    case 'zh':
      return `约 ${m} 分钟阅读`
    case 'ja':
      return `約 ${m} 分で読めます`
    case 'ko':
      return `약 ${m}분 소요`
    case 'de':
      return `${m} Min. Lesezeit`
    case 'fr':
      return `${m} min de lecture`
    case 'es':
      return `${m} min de lectura`
    case 'pt':
      return `${m} min de leitura`
    default:
      return `${m} min read`
  }
}

interface CandidateLike {
  lang: string
  status?: BlogVariantStatus
  source?: string
}

/**
 * Step 1 of the dual-source rule for one slug: resolves one public candidate per
 * `(locale, slug)` pair and, separately, one preview candidate per locale for admins.
 * - No D1 row: same-locale static file is the candidate (if present).
 * - D1 published: D1 article overrides same-locale static file.
 * - D1 draft: same-locale static stays public; draft only appears in authorized preview.
 * - D1 archived: tombstone for that language version (no public candidate).
 */
export function buildSlugLocaleCandidates<T extends CandidateLike>(
  staticItems: readonly T[],
  d1Items: readonly T[],
  options?: { allowDraftPreview?: boolean },
): { publicCandidates: T[]; previewCandidates: T[]; publicLocales: string[] } {
  const staticByLocale = new Map<string, T>()
  for (const item of staticItems) {
    const locale = normalizeBlogLocale(item.lang)
    if (!staticByLocale.has(locale)) staticByLocale.set(locale, item)
  }
  const d1ByLocale = new Map<string, T>()
  for (const item of d1Items) {
    const locale = normalizeBlogLocale(item.lang)
    if (!d1ByLocale.has(locale)) d1ByLocale.set(locale, item)
  }

  const locales = new Set<string>([...staticByLocale.keys(), ...d1ByLocale.keys()])
  const orderedLocales = Array.from(locales).sort((a, b) => {
    const ai = (BLOG_LOCALE_PRIORITY as readonly string[]).indexOf(a)
    const bi = (BLOG_LOCALE_PRIORITY as readonly string[]).indexOf(b)
    const an = ai < 0 ? 999 : ai
    const bn = bi < 0 ? 999 : bi
    return an !== bn ? an - bn : a.localeCompare(b)
  })

  const publicCandidates: T[] = []
  const previewCandidates: T[] = []

  for (const locale of orderedLocales) {
    const st = staticByLocale.get(locale)
    const d1 = d1ByLocale.get(locale)
    const status: BlogVariantStatus = d1?.status ?? 'published'

    if (!d1) {
      if (st) publicCandidates.push(st)
      if (st) previewCandidates.push(st)
      continue
    }
    if (status === 'published') {
      publicCandidates.push(d1)
      previewCandidates.push(d1)
      continue
    }
    if (status === 'draft') {
      if (st) publicCandidates.push(st)
      if (options?.allowDraftPreview) previewCandidates.push(d1)
      else if (st) previewCandidates.push(st)
      continue
    }
    // Archived tombstone: hidden from public candidates; only visible in admin preview.
    if (options?.allowDraftPreview) previewCandidates.push(d1)
  }

  return {
    publicCandidates,
    previewCandidates: options?.allowDraftPreview ? previewCandidates : publicCandidates,
    publicLocales: publicCandidates.map(item => normalizeBlogLocale(item.lang)),
  }
}

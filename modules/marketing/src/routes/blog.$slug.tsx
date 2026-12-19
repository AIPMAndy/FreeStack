import { createFileRoute, notFound } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, Check, Copy, Share2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { languageNames, type Locale } from '../i18n'
import { usePublicSiteConfig } from '../kernel/public-config-context'
import { cn } from '../lib/cn'
import { formatReadingTime, parseBlogLocale } from '../marketing/blog-merge'
import { getBlogPost } from '../marketing/content.functions'
import { Link, marketingLinkProps } from '../marketing/links'
import { MarketingLayout, useMarketingLocale } from '../marketing/MarketingLayout'
import { buildHeadMeta, resolveHeadOrigin } from '../seo'
import { officialDemo, siteSeo, testProtection } from '../studio/site'

function languageBadge(lang: string): string {
  return Object.hasOwn(languageNames, lang) ? languageNames[lang as Locale] : lang.toUpperCase()
}

const TOC_TITLES: Record<Locale, string> = {
  en: 'On this page',
  zh: '文章目录',
  ja: '目次',
  ko: '목차',
  de: 'Inhalt',
  fr: 'Sommaire',
  es: 'Contenido',
  pt: 'Neste artigo',
}

const COPY_LABELS: Record<Locale, {
  copy: string
  copied: string
  share: string
  draftBanner: string
  fallbackNotice: string
  ctaTitle: string
  ctaStudio: string
  ctaPricing: string
}> = {
  en: {
    copy: 'Copy', copied: 'Copied', share: 'Share article',
    draftBanner: 'Admin draft preview — not publicly visible yet.',
    fallbackNotice: 'This article is not available in your selected language yet. Below is the original text in {lang}.',
    ctaTitle: 'Ready to turn ideas into real product assets?',
    ctaStudio: 'Open Studio', ctaPricing: 'View pricing',
  },
  zh: {
    copy: '复制', copied: '已复制', share: '分享文章',
    draftBanner: '管理员草稿预览模式 — 当前文章尚未公开发布。',
    fallbackNotice: '本文暂未提供当前语言版本，以下为 {lang} 原文。',
    ctaTitle: '准备好把灵感变成真实的产品素材了吗？',
    ctaStudio: '打开工作台', ctaPricing: '查看定价',
  },
  ja: {
    copy: 'コピー', copied: 'コピー済み', share: '記事を共有',
    draftBanner: '管理者向け下書きプレビュー（未公開）',
    fallbackNotice: '選択した言語の翻訳はまだありません。以下は {lang} の原文です。',
    ctaTitle: 'アイデアをすぐにプロダクト素材へ。',
    ctaStudio: 'スタジオを開く', ctaPricing: '料金プラン',
  },
  ko: {
    copy: '복사', copied: '복사됨', share: '글 공유',
    draftBanner: '관리자 초안 미리보기(아직 공개되지 않음)',
    fallbackNotice: '선택한 언어 버전이 아직 없습니다. 아래는 {lang} 원문입니다.',
    ctaTitle: '아이디어를 바로 결과물로 만들어 보세요.',
    ctaStudio: '스튜디오 열기', ctaPricing: '요금 보기',
  },
  de: {
    copy: 'Kopieren', copied: 'Kopiert', share: 'Artikel teilen',
    draftBanner: 'Admin-Entwurfsvorschau — noch nicht öffentlich.',
    fallbackNotice: 'Dieser Artikel liegt in der gewählten Sprache noch nicht vor. Unten sehen Sie das Original auf {lang}.',
    ctaTitle: 'Bereit, Ideen in echte Produktassets zu verwandeln?',
    ctaStudio: 'Studio öffnen', ctaPricing: 'Preise ansehen',
  },
  fr: {
    copy: 'Copier', copied: 'Copié', share: 'Partager',
    draftBanner: 'Aperçu brouillon administrateur — non publié.',
    fallbackNotice: 'Cet article n’est pas encore disponible dans votre langue. Voici le texte original en {lang}.',
    ctaTitle: 'Prêt à transformer vos idées en supports concrets ?',
    ctaStudio: 'Ouvrir le studio', ctaPricing: 'Voir les tarifs',
  },
  es: {
    copy: 'Copiar', copied: 'Copiado', share: 'Compartir artículo',
    draftBanner: 'Vista previa de borrador — aún no publicado.',
    fallbackNotice: 'Este artículo aún no está disponible en el idioma elegido. A continuación se muestra el original en {lang}.',
    ctaTitle: '¿Listo para convertir ideas en materiales reales?',
    ctaStudio: 'Abrir Studio', ctaPricing: 'Ver precios',
  },
  pt: {
    copy: 'Copiar', copied: 'Copiado', share: 'Partilhar artigo',
    draftBanner: 'Prévia de rascunho — ainda não publicado.',
    fallbackNotice: 'Este artigo ainda não está disponível no idioma escolhido. Segue o texto original em {lang}.',
    ctaTitle: 'Pronto para transformar ideias em materiais reais?',
    ctaStudio: 'Abrir Studio', ctaPricing: 'Ver preços',
  },
}

function safeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
}

export const Route = createFileRoute('/blog/$slug')({
  validateSearch: (search: Record<string, unknown>) => {
    const lang = parseBlogLocale(search.lang)
    return {
      ...(lang ? { lang } : {}),
      ...(search.preview === '1' || search.preview === 1 || search.preview === true ? { preview: '1' } : {}),
    }
  },
  loaderDeps: ({ search }) => ({ preview: search.preview === '1', lang: search.lang }),
  loader: async ({ params, deps }) => {
    const result = await getBlogPost({ data: { slug: params.slug, lang: deps.lang, preview: deps.preview } })
    if (!result?.post) throw notFound()
    return result
  },
  head: ({ loaderData }) => {
    const post = loaderData?.post
    if (!post) {
      return buildHeadMeta({
        title: `404 · ${siteSeo.siteName || 'Launch Studio'}`,
        description: 'Article not found.',
        siteName: siteSeo.siteName,
        siteUrl: siteSeo.siteUrl,
        ogImage: siteSeo.ogImage,
        twitterCard: siteSeo.twitterCard,
        robots: { officialDemo, testProtection },
        noindex: true,
      })
    }
    const publicLocales = Array.isArray(loaderData.publicLocales) ? loaderData.publicLocales : [post.lang]
    const canonicalPath = publicLocales.length > 1 && post.lang !== 'en'
      ? `/blog/${post.slug}?lang=${encodeURIComponent(post.lang)}`
      : `/blog/${post.slug}`
    const head = buildHeadMeta({
      title: `${post.title} · ${siteSeo.siteName || 'Launch Studio'}`,
      description: post.summary || siteSeo.description,
      siteName: siteSeo.siteName,
      siteUrl: siteSeo.siteUrl,
      canonicalPath,
      ogImage: post.coverImage || siteSeo.ogImage,
      ogType: 'article',
      twitterCard: siteSeo.twitterCard,
      robots: { officialDemo, testProtection },
      noindex: post.status === 'draft' || post.status === 'archived' || loaderData.isPreview,
    })
    const origin = resolveHeadOrigin(siteSeo.siteUrl)
    if (origin && publicLocales.length > 1 && post.status === 'published') {
      for (const code of publicLocales) {
        const suffix = code === 'en' ? '' : `?lang=${encodeURIComponent(code)}`
        head.links.push({ rel: 'alternate', hrefLang: code, href: `${origin}/blog/${post.slug}${suffix}` })
      }
      head.links.push({ rel: 'alternate', hrefLang: 'x-default', href: `${origin}/blog/${post.slug}` })
    }
    return head
  },
  component: BlogPostPage,
  notFoundComponent: BlogPostNotFound,
})

function BlogPostPage() {
  const { post, isPreview } = Route.useLoaderData()
  const { locale, chooseLocale, copy } = useMarketingLocale()
  const site = usePublicSiteConfig()
  const proseRef = useRef<HTMLDivElement | null>(null)
  const labels = COPY_LABELS[locale] ?? COPY_LABELS.en
  const hasToc = Array.isArray(post.toc) && post.toc.length >= 2
  const [activeTocId, setActiveTocId] = useState('')
  const [shared, setShared] = useState(false)
  const postLangLabel = languageBadge(post.lang)
  const showFallbackNotice = post.lang !== locale

  // Enhance fenced code blocks with an unobtrusive Copy button.
  useEffect(() => {
    const root = proseRef.current
    if (!root || !post.html) return
    const pres = root.querySelectorAll('pre')
    const added: HTMLButtonElement[] = []
    for (const pre of pres) {
      if (pre.querySelector('.mkt-code-copy')) continue
      pre.style.position = 'relative'
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'mkt-code-copy'
      btn.textContent = labels.copy
      btn.addEventListener('click', () => {
        const text = pre.querySelector('code')?.textContent ?? pre.textContent ?? ''
        void navigator.clipboard?.writeText(text).then(() => {
          btn.textContent = labels.copied
          window.setTimeout(() => {
            btn.textContent = labels.copy
          }, 1500)
        })
      })
      pre.appendChild(btn)
      added.push(btn)
    }
    return () => {
      for (const btn of added) btn.remove()
    }
  }, [post.html, labels.copy, labels.copied])

  useEffect(() => {
    const root = proseRef.current
    if (!root || !hasToc || !post.html || typeof IntersectionObserver === 'undefined') return
    const headings = Array.from(root.querySelectorAll('h2[id], h3[id]'))
    if (!headings.length) return
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting)
      if (visible.length > 0) {
        visible.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        setActiveTocId(visible[0]!.target.id)
        return
      }
      // Fallback: highlight nearest heading above viewport threshold during fast scroll jumps.
      let bestId = ''
      let bestTop = -Infinity
      for (const heading of headings) {
        const top = heading.getBoundingClientRect().top
        if (top <= 120 && top > bestTop) {
          bestTop = top
          bestId = heading.id
        }
      }
      if (bestId) setActiveTocId(bestId)
    }, { rootMargin: '-15% 0px -70% 0px' })
    for (const heading of headings) observer.observe(heading)
    return () => observer.disconnect()
  }, [post.html, hasToc])

  async function handleShare() {
    const url = window.location.href
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: post.title, url })
        return
      }
    } catch {
      // Fall through to clipboard copy if native share was dismissed or unavailable.
    }
    try {
      await navigator.clipboard.writeText(url)
      setShared(true)
      window.setTimeout(() => setShared(false), 2000)
    } catch {
      // Clipboard optional in restricted browser contexts.
    }
  }

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: post.title,
    description: post.summary || site.siteSubtitle,
    datePublished: post.date,
    ...(post.updatedAt ? { dateModified: post.updatedAt } : {}),
    inLanguage: post.lang,
    ...(post.coverImage ? { image: post.coverImage } : {}),
    author: {
      '@type': 'Organization',
      name: post.author || site.brandName,
    },
    publisher: {
      '@type': 'Organization',
      name: site.brandName,
    },
  }

  const studioHref = `/studio?lang=${encodeURIComponent(locale)}`

  return (
    <MarketingLayout active="blog" locale={locale} chooseLocale={chooseLocale} copy={copy}>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: Safe JSON-LD escaped against script tag breakout
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />

      <section className="py-12 sm:py-16">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
            <Link
              to="/blog"
              {...marketingLinkProps(locale)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              <span>{copy.blog.backToList}</span>
            </Link>
            <button
              type="button"
              onClick={() => void handleShare()}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-[var(--radius-button)] border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              {shared ? <Check className="size-3.5 text-success-ink" aria-hidden="true" /> : <Share2 className="size-3.5" aria-hidden="true" />}
              <span>{shared ? labels.copied : labels.share}</span>
            </button>
          </div>

          {(post.status === 'draft' || isPreview) && (
            <div className="mb-6 rounded-[var(--radius-card)] border border-warning/40 bg-warning/10 px-4 py-3 text-sm font-medium text-foreground">
              {labels.draftBanner}
            </div>
          )}

          {hasToc && (
            <details className="mb-8 rounded-[var(--radius-card)] border border-border bg-card px-4 py-3 lg:hidden">
              <summary className="cursor-pointer text-sm font-medium text-foreground">
                {TOC_TITLES[locale] ?? TOC_TITLES.en}
              </summary>
              <ul className="mt-3 space-y-2 text-sm">
                {post.toc.map(item => (
                  <li key={item.id} className={item.level === 3 ? 'pl-4' : undefined}>
                    <a
                      href={`#${item.id}`}
                      aria-current={activeTocId === item.id ? 'location' : undefined}
                      className={activeTocId === item.id ? 'font-medium text-primary-ink' : 'text-muted-foreground hover:text-foreground'}
                    >
                      {item.text}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div
            className={cn(
              'grid gap-12',
              hasToc ? 'lg:grid-cols-[minmax(0,1fr)_15rem] lg:items-start' : 'mx-auto max-w-3xl',
            )}
          >
            <article lang={post.lang} className="min-w-0 max-w-3xl">
              <header className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                  <time dateTime={post.date}>{post.date}</time>
                  <span>·</span>
                  <span>{formatReadingTime(post.readingMinutes ?? 3, locale)}</span>
                  <span>·</span>
                  <span className="rounded-[var(--radius-badge)] bg-accent px-2 py-0.5 font-medium text-foreground">
                    {languageBadge(post.lang)}
                  </span>
                  {post.author && (
                    <>
                      <span>·</span>
                      <span>{post.author}</span>
                    </>
                  )}
                </div>

                <h1 className="font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] leading-[1.15] text-foreground sm:text-5xl">
                  {post.title}
                </h1>

                {post.summary && (
                  <p className="text-lg leading-relaxed text-muted-foreground">{post.summary}</p>
                )}

                {post.tags && post.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {post.tags.map(tag => (
                      <span
                        key={tag}
                        className="rounded-[var(--radius-badge)] border border-border bg-card px-2.5 py-0.5 text-xs text-muted-foreground"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </header>

              {showFallbackNotice && !isPreview && (
                <p className="mt-6 rounded-[var(--radius-card)] border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
                  {labels.fallbackNotice.replace('{lang}', postLangLabel)}
                </p>
              )}

              {post.coverImage && (
                <figure className="my-8 overflow-hidden rounded-[var(--radius-lg-surface)] border border-border/80 bg-muted/20">
                  <img
                    src={post.coverImage}
                    alt={post.title}
                    loading="eager"
                    decoding="async"
                    className="aspect-video w-full object-cover"
                  />
                </figure>
              )}

              <div
                ref={proseRef}
                className="mkt-prose mt-8"
                // biome-ignore lint/security/noDangerouslySetInnerHtml: HTML is generated by our escaping GFM Markdown parser
                dangerouslySetInnerHTML={{ __html: post.html }}
              />

              <div className="mt-12 rounded-[var(--radius-card)] border border-border bg-card p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h2 className="font-display text-base font-semibold text-foreground">{labels.ctaTitle}</h2>
                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <a
                        href={studioHref}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-button)] bg-primary px-4 text-xs font-medium text-primary-foreground"
                      >
                        <span>{labels.ctaStudio}</span>
                        <ArrowRight className="size-3.5" aria-hidden="true" />
                      </a>
                      <Link
                        to="/pricing"
                        {...marketingLinkProps(locale)}
                        className="inline-flex min-h-11 items-center rounded-[var(--radius-button)] border border-border bg-background px-4 text-xs font-medium text-foreground hover:bg-accent"
                      >
                        {labels.ctaPricing}
                      </Link>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleShare()}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-button)] border border-border px-3 text-xs font-medium text-foreground hover:bg-accent"
                  >
                    <Copy className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span>{shared ? labels.copied : labels.share}</span>
                  </button>
                </div>
              </div>
            </article>

            {hasToc && (
              <aside className="hidden lg:sticky lg:top-24 lg:block" aria-label={TOC_TITLES[locale] ?? TOC_TITLES.en}>
                <div className="space-y-3 border-l border-border/80 pl-4">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {TOC_TITLES[locale] ?? TOC_TITLES.en}
                  </h2>
                  <nav>
                    <ul className="space-y-2 text-[13px]">
                      {post.toc.map(item => (
                        <li key={item.id} className={item.level === 3 ? 'pl-3' : undefined}>
                          <a
                            href={`#${item.id}`}
                            aria-current={activeTocId === item.id ? 'location' : undefined}
                            className={cn(
                              'block leading-snug transition-colors hover:text-foreground',
                              activeTocId === item.id ? 'font-semibold text-primary-ink' : 'text-muted-foreground',
                            )}
                          >
                            {item.text}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </nav>
                </div>
              </aside>
            )}
          </div>
        </div>
      </section>
    </MarketingLayout>
  )
}

function BlogPostNotFound() {
  const { locale, chooseLocale, copy } = useMarketingLocale()

  return (
    <MarketingLayout active="blog" locale={locale} chooseLocale={chooseLocale} copy={copy}>
      <section className="py-20">
        <div className="mx-auto max-w-xl px-4 text-center sm:px-6">
          <h1 className="font-display text-3xl font-[var(--heading-weight)] tracking-tight text-foreground">
            {copy.blog.notFound}
          </h1>
          <div className="mt-6">
            <Link
              to="/blog"
              {...marketingLinkProps(locale)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-button)] border border-border bg-card px-4 py-2 text-sm font-medium text-foreground hover:bg-accent"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              <span>{copy.blog.backToList}</span>
            </Link>
          </div>
        </div>
      </section>
    </MarketingLayout>
  )
}

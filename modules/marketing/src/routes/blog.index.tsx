import { createFileRoute } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { languageNames, type Locale } from '../i18n'
import { formatReadingTime, parseBlogLocale } from '../marketing/blog-merge'
import { getBlogIndex } from '../marketing/content.functions'
import { marketingCopy } from '../marketing/i18n'
import { Link, marketingLinkProps } from '../marketing/links'
import { MarketingLayout, useMarketingLocale } from '../marketing/MarketingLayout'
import { routeHead } from '../route-head'
import { officialDemo, siteSeo, testProtection } from '../studio/site'

function languageBadge(lang: string): string {
  return Object.hasOwn(languageNames, lang) ? languageNames[lang as Locale] : lang.toUpperCase()
}

export const Route = createFileRoute('/blog/')({
  validateSearch: (search: Record<string, unknown>) => {
    const lang = parseBlogLocale(search.lang)
    return lang ? { lang } : {}
  },
  loaderDeps: ({ search }) => ({ lang: search.lang }),
  loader: ({ deps }) => getBlogIndex({ data: { lang: deps.lang } }),
  head: ({ match }) =>
    routeHead(
      {
        match,
        title: `Blog · ${siteSeo.siteName || 'Launch Studio'}`,
        description: 'Product updates, practical guides, and notes from the team.',
        siteName: siteSeo.siteName,
        siteUrl: siteSeo.siteUrl,
        canonicalPath: '/blog',
        ogImage: siteSeo.ogImage,
        twitterCard: siteSeo.twitterCard,
        robots: { officialDemo, testProtection },
      },
      locale => {
        const copy = marketingCopy(locale)
        return {
          title: `${copy.blog.title} · ${siteSeo.siteName || 'Launch Studio'}`,
          description: copy.blog.subtitle,
        }
      },
    ),
  component: BlogIndexPage,
})

function BlogIndexPage() {
  const posts = Route.useLoaderData()
  const { locale, chooseLocale, copy } = useMarketingLocale()
  const orderedPosts = [...posts].sort((a, b) => {
    const aMatch = a.lang === locale ? 0 : 1
    const bMatch = b.lang === locale ? 0 : 1
    if (aMatch !== bMatch) return aMatch - bMatch
    return b.date.localeCompare(a.date)
  })
  const hasForeignSamples = orderedPosts.some(post => post.lang !== locale)

  return (
    <MarketingLayout active="blog" locale={locale} chooseLocale={chooseLocale} copy={copy}>
      <section className="py-16 sm:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="mx-auto max-w-2xl text-center">
            <h1 className="font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground sm:text-5xl">
              {copy.blog.title}
            </h1>
            <p className="mt-4 text-base leading-relaxed text-muted-foreground sm:text-lg">{copy.blog.subtitle}</p>
            {hasForeignSamples && (
              <p className="mt-2 text-xs text-muted-foreground/80">{copy.blog.sampleLanguageHint}</p>
            )}
          </div>

          <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {orderedPosts.map(post => (
              <article
                key={post.slug}
                lang={post.lang}
                className="group flex flex-col overflow-hidden bg-card text-card-foreground transition-colors hover:border-border-strong"
                style={{
                  borderRadius: 'var(--radius-card)',
                  borderWidth: 'var(--card-border-width)',
                  borderStyle: 'solid',
                  borderColor: 'var(--card-border-color)',
                  boxShadow: 'var(--card-shadow)',
                }}
              >
                {post.coverImage && (
                  <Link
                    to="/blog/$slug"
                    params={{ slug: post.slug }}
                    {...marketingLinkProps(locale)}
                    className="block aspect-video w-full overflow-hidden border-b border-border/60 bg-muted/30"
                  >
                    <img
                      src={post.coverImage}
                      alt={post.title}
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  </Link>
                )}

                <div className="flex flex-1 flex-col gap-3 p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="tabular-nums">
                      {post.date} · {formatReadingTime(post.readingMinutes ?? 3, locale)}
                    </span>
                    <span
                      className="inline-flex items-center rounded-[var(--radius-badge)] bg-accent px-2 py-0.5 text-[11px] font-medium text-foreground"
                      title={`${copy.blog.languageLabel}: ${languageBadge(post.lang)}`}
                    >
                      {languageBadge(post.lang)}
                    </span>
                  </div>

                  <h2 className="font-display text-lg font-[var(--heading-weight)] tracking-tight text-foreground">
                    <Link
                      to="/blog/$slug"
                      params={{ slug: post.slug }}
                      {...marketingLinkProps(locale)}
                      className="transition-colors hover:text-primary-ink"
                    >
                      {post.title}
                    </Link>
                  </h2>

                  {post.summary && (
                    <p className="line-clamp-3 text-sm leading-relaxed text-muted-foreground">{post.summary}</p>
                  )}

                  {post.tags && post.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {post.tags.slice(0, 3).map(tag => (
                        <span
                          key={tag}
                          className="rounded-[var(--radius-badge)] border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-auto pt-4">
                    <Link
                      to="/blog/$slug"
                      params={{ slug: post.slug }}
                      {...marketingLinkProps(locale)}
                      className="inline-flex items-center gap-1.5 text-sm font-medium text-primary-ink transition-opacity hover:opacity-80"
                    >
                      <span>{copy.blog.readMore}</span>
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>
    </MarketingLayout>
  )
}

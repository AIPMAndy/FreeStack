import { ArrowRight } from 'lucide-react'
import { ScrollReveal } from '../components/ui/scroll-reveal'
import type { Locale } from '../i18n'
import { Link, marketingLinkProps } from '../marketing/links'
import type { MarketingCopy } from '../marketing/types'

export function CtaBlock({
  copy,
  locale,
  studioHref,
}: {
  readonly copy: MarketingCopy['ctaBanner']
  readonly locale: Locale
  readonly studioHref: string
}) {
  return (
    <section className="pb-20 pt-6 sm:pb-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <ScrollReveal>
          <div
            className="relative overflow-hidden bg-card px-6 py-12 text-center sm:px-12 sm:py-16"
            style={{
              borderRadius: 'var(--radius-lg-surface)',
              borderWidth: 'var(--card-border-width)',
              borderStyle: 'solid',
              borderColor: 'var(--card-border-color)',
              boxShadow: 'var(--card-shadow)',
              backgroundImage: 'var(--hero-accent-bg)',
              backgroundSize: 'var(--hero-accent-size)',
            }}
          >
            <h2 className="mx-auto max-w-2xl font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground sm:text-4xl">
              {copy.title}
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-base leading-relaxed text-muted-foreground">{copy.subtitle}</p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                to="/waitlist"
                {...marketingLinkProps(locale, { source: 'landing' })}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-[var(--radius-button)] bg-primary px-6 text-sm font-medium text-primary-foreground shadow-[var(--button-primary-shadow)] transition-opacity hover:opacity-90"
              >
                <span>{copy.primary}</span>
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
              <a
                href={studioHref}
                className="inline-flex h-11 items-center justify-center rounded-[var(--radius-button)] border border-border bg-background/90 px-6 text-sm font-medium text-foreground transition-colors hover:bg-accent"
              >
                {copy.secondary}
              </a>
            </div>
          </div>
        </ScrollReveal>
      </div>
    </section>
  )
}

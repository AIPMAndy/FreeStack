import { Globe, Layers, ShieldCheck, Sparkles } from 'lucide-react'
import { ScrollReveal } from '../components/ui/scroll-reveal'
import type { MarketingFeatureItem } from '../marketing/types'

const FEATURE_ICONS = [Globe, Layers, Sparkles, ShieldCheck] as const

export function FeaturesBlock({
  title,
  subtitle,
  items,
}: {
  readonly title: string
  readonly subtitle: string
  readonly items: readonly MarketingFeatureItem[]
}) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground sm:text-4xl">
            {title}
          </h2>
          <p className="mt-3 text-base leading-relaxed text-muted-foreground">{subtitle}</p>
        </div>

        <div className="mt-12 grid gap-5 sm:grid-cols-2">
          {items.map((item, idx) => {
            const Icon = FEATURE_ICONS[idx % FEATURE_ICONS.length]
            return (
              <ScrollReveal key={item.title} staggerIndex={idx}>
                <article
                  className="flex h-full flex-col gap-3 bg-card p-6 text-card-foreground transition-colors hover:border-border-strong"
                  style={{
                    borderRadius: 'var(--radius-card)',
                    borderWidth: 'var(--card-border-width)',
                    borderStyle: 'solid',
                    borderColor: 'var(--card-border-color)',
                    boxShadow: 'var(--card-shadow)',
                  }}
                >
                  <div className="inline-flex size-10 items-center justify-center rounded-[var(--radius-sm)] border border-border/80 bg-accent/60 text-foreground">
                    <Icon className="size-4" aria-hidden="true" />
                  </div>
                  <h3 className="font-display text-lg font-[var(--heading-weight)] tracking-tight text-foreground">
                    {item.title}
                  </h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{item.description}</p>
                </article>
              </ScrollReveal>
            )
          })}
        </div>
      </div>
    </section>
  )
}

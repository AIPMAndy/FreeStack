import { ScrollReveal } from '../components/ui/scroll-reveal'
import type { MarketingStepItem } from '../marketing/types'

export function WorkflowBlock({
  title,
  subtitle,
  steps,
}: {
  readonly title: string
  readonly subtitle: string
  readonly steps: readonly MarketingStepItem[]
}) {
  return (
    <section className="border-y border-border/60 bg-muted/25 py-16 sm:py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground sm:text-4xl">
            {title}
          </h2>
          <p className="mt-3 text-base leading-relaxed text-muted-foreground">{subtitle}</p>
        </div>

        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {steps.map((item, idx) => (
            <ScrollReveal key={item.step} staggerIndex={idx}>
              <article
                className="flex h-full flex-col gap-3 bg-card p-6 text-card-foreground"
                style={{
                  borderRadius: 'var(--radius-card)',
                  borderWidth: 'var(--card-border-width)',
                  borderStyle: 'solid',
                  borderColor: 'var(--card-border-color)',
                  boxShadow: 'var(--card-shadow)',
                }}
              >
                <span className="font-mono text-xs font-semibold tracking-widest text-primary-ink tabular-nums">
                  {item.step}
                </span>
                <h3 className="font-display text-lg font-[var(--heading-weight)] tracking-tight text-foreground">
                  {item.title}
                </h3>
                <p className="text-sm leading-relaxed text-muted-foreground">{item.description}</p>
              </article>
            </ScrollReveal>
          ))}
        </div>
      </div>
    </section>
  )
}

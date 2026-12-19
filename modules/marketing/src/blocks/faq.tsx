import { ChevronDown } from 'lucide-react'
import { ScrollReveal } from '../components/ui/scroll-reveal'
import type { MarketingFaqItem } from '../marketing/types'

export function FaqBlock({
  title,
  items,
}: {
  readonly title: string
  readonly items: readonly MarketingFaqItem[]
}) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-3xl px-4 sm:px-6">
        <ScrollReveal>
          <h2 className="text-center font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground sm:text-4xl">
            {title}
          </h2>

          <div className="mt-10 divide-y divide-border/80 border-y border-border/80">
            {items.map(item => (
              <details key={item.q} className="group py-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-left text-base font-medium text-foreground transition-colors hover:text-primary-ink [&::-webkit-details-marker]:hidden">
                  <span>{item.q}</span>
                  <ChevronDown
                    className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180"
                    aria-hidden="true"
                  />
                </summary>
                <p className="mt-3 pr-8 text-sm leading-relaxed text-muted-foreground">{item.a}</p>
              </details>
            ))}
          </div>
        </ScrollReveal>
      </div>
    </section>
  )
}

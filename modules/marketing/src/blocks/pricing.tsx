import { Check } from 'lucide-react'
import { useState } from 'react'
import { ScrollReveal } from '../components/ui/scroll-reveal'
import type { Locale } from '../i18n'
import { cn } from '../lib/cn'
import { publicHref } from '../locale-paths'
import {
  cadenceSuffix,
  derivePricingView,
  formatMinorCurrency,
  type PublicPricingConfig,
  type PublicPricingOffer,
} from '../marketing/pricing-config'
import type { MarketingCopy } from '../marketing/types'

export function PricingBlock({
  config,
  copy,
  locale,
  hasCommerce,
  headingAs = 'h1',
}: {
  readonly config: PublicPricingConfig
  readonly copy: MarketingCopy['pricing']
  readonly locale: Locale
  readonly hasCommerce: boolean
  readonly headingAs?: 'h1' | 'h2'
}) {
  const [interval, setInterval] = useState<'monthly' | 'yearly'>('monthly')
  const { offers, catalogConfigured } = config
  const derived = derivePricingView(config, copy, locale)
  const yearlyOffer = derived.yearlyOffer
  const effectiveInterval = yearlyOffer ? interval : 'monthly'
  const liveCheckoutEnabled = hasCommerce && catalogConfigured
  const subscriptionOffer = offers.subscription
  const creditsOffer = offers.credits
  const featureOffer = offers.feature

  const localizedPrice = (offer?: PublicPricingOffer) =>
    offer
      ? typeof offer.amountMinor === 'number' && offer.currency
        ? formatMinorCurrency(offer.amountMinor, offer.currency, locale)
        : offer.priceDisplay
      : ''

  const subscriptionSku = subscriptionOffer
    ? effectiveInterval === 'yearly' && yearlyOffer
      ? yearlyOffer.sku
      : subscriptionOffer.sku
    : ''
  const subscriptionPrice = subscriptionOffer
    ? effectiveInterval === 'yearly' && yearlyOffer
      ? yearlyOffer.monthlyDisplay
      : localizedPrice(subscriptionOffer)
    : ''
  const subscriptionSuffix = effectiveInterval === 'yearly' && yearlyOffer
    ? `${copy.perMonth} · ${copy.billedYearly}`
    : cadenceSuffix(subscriptionOffer?.cadence ?? subscriptionOffer?.interval, copy)

  const subscriptionCheckout = Boolean(liveCheckoutEnabled && subscriptionOffer?.available !== false)
  const creditsCheckout = Boolean(liveCheckoutEnabled && creditsOffer?.available !== false)
  const featureCheckout = Boolean(liveCheckoutEnabled && featureOffer?.available !== false)

  const [waitlist, query] = publicHref('/waitlist', locale).split('?')
  const offerHref = (sku: string, checkoutEnabled: boolean) =>
    checkoutEnabled
      ? `/account/billing?sku=${encodeURIComponent(sku)}&lang=${locale}`
      : `${waitlist}?plan=${encodeURIComponent(sku)}${query ? '&' + query : ''}`

  const subscriptionDisplay = subscriptionOffer?.display?.[locale] ?? subscriptionOffer?.display?.en
  const creditsDisplay = creditsOffer?.display?.[locale] ?? creditsOffer?.display?.en
  const featureDisplay = featureOffer?.display?.[locale] ?? featureOffer?.display?.en

  const HeadingTag = headingAs

  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          {!liveCheckoutEnabled && (
            <span className="mb-4 inline-flex items-center rounded-[var(--radius-pill)] border border-border bg-accent/60 px-3 py-1 text-xs font-medium text-muted-foreground">
              {copy.sampleBadge}
            </span>
          )}
          <HeadingTag className="font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground sm:text-5xl">
            {copy.title}
          </HeadingTag>
          <p className="mt-4 text-base leading-relaxed text-muted-foreground sm:text-lg">{derived.subtitle}</p>
          {!liveCheckoutEnabled && (
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground/85">{copy.sampleNotice}</p>
          )}
        </div>

        {derived.showIntervalToggle && (
          <div className="mt-8 mb-8 flex justify-center">
            <fieldset
              aria-label="Billing interval"
              className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-border bg-muted/50 p-1"
            >
              <button
                type="button"
                aria-pressed={effectiveInterval === 'monthly'}
                onClick={() => setInterval('monthly')}
                className={cn(
                  'rounded-[var(--radius-pill)] px-4 py-1.5 text-xs font-medium transition-colors sm:text-sm',
                  effectiveInterval === 'monthly'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {copy.monthly}
              </button>
              <button
                type="button"
                aria-pressed={effectiveInterval === 'yearly'}
                onClick={() => setInterval('yearly')}
                className={cn(
                  'rounded-[var(--radius-pill)] px-4 py-1.5 text-xs font-medium transition-colors sm:text-sm',
                  effectiveInterval === 'yearly'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {derived.saveBadge ? `${copy.yearly} · ${derived.saveBadge}` : copy.yearly}
              </button>
            </fieldset>
          </div>
        )}

        <ScrollReveal staggerIndex={1}>
          <div
            className={cn(
              'mt-10 grid gap-6',
              [derived.visibleOffers.subscription, derived.visibleOffers.credits, derived.visibleOffers.feature].filter(Boolean)
                .length === 1
                ? 'mx-auto max-w-md grid-cols-1'
                : [derived.visibleOffers.subscription, derived.visibleOffers.credits, derived.visibleOffers.feature].filter(Boolean)
                      .length === 2
                  ? 'mx-auto max-w-4xl md:grid-cols-2'
                  : 'lg:grid-cols-3',
            )}
          >
            {derived.visibleOffers.subscription && subscriptionOffer && (
            <article
              className="relative flex flex-col bg-card p-7 text-card-foreground ring-1 ring-primary/25"
              style={{
                borderRadius: 'var(--radius-card)',
                borderWidth: 'var(--card-border-width)',
                borderStyle: 'solid',
                borderColor: 'var(--primary)',
                boxShadow: 'var(--card-shadow)',
              }}
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <span className="inline-flex items-center rounded-[var(--radius-badge)] bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary-ink">
                  {copy.subscriptionTag}
                  {!subscriptionCheckout ? ` · ${copy.sampleBadge}` : ''}
                </span>
              </div>
              <h3 className="font-display text-xl font-[var(--heading-weight)] tracking-tight text-foreground">
                {subscriptionDisplay?.name ?? copy.subscriptionName}
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                {subscriptionDisplay?.description ?? copy.subscriptionDesc}
              </p>

              <div className="mt-6 flex items-baseline gap-1.5 border-b border-border/70 pb-6">
                <span className="font-display text-4xl font-[var(--heading-weight)] tracking-tight text-foreground tabular-nums">
                  {subscriptionPrice}
                </span>
                <span className="text-xs text-muted-foreground">{subscriptionSuffix}</span>
              </div>

              <ul className="my-6 flex-1 space-y-3 text-sm text-foreground/90">
                {(subscriptionDisplay?.features?.length ? subscriptionDisplay.features : derived.subscriptionFeatures).map(item => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <a
                href={offerHref(subscriptionSku, subscriptionCheckout)}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-button)] bg-primary px-4 text-sm font-medium text-primary-foreground shadow-[var(--button-primary-shadow)] transition-opacity hover:opacity-90"
              >
                <span>{subscriptionCheckout ? copy.subscriptionCta : copy.sampleWaitlistCta}</span>
              </a>
            </article>
          )}

          {derived.visibleOffers.credits && creditsOffer && (
            <article
              className="flex flex-col bg-card p-7 text-card-foreground"
              style={{
                borderRadius: 'var(--radius-card)',
                borderWidth: 'var(--card-border-width)',
                borderStyle: 'solid',
                borderColor: 'var(--card-border-color)',
                boxShadow: 'var(--card-shadow)',
              }}
            >
              <div className="mb-4">
                <span className="inline-flex items-center rounded-[var(--radius-badge)] bg-accent px-2.5 py-0.5 text-xs font-medium text-foreground">
                  {copy.creditsTag}
                  {!creditsCheckout ? ` · ${copy.sampleBadge}` : ''}
                </span>
              </div>
              <h3 className="font-display text-xl font-[var(--heading-weight)] tracking-tight text-foreground">
                {creditsDisplay?.name ?? derived.creditsName}
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                {creditsDisplay?.description ?? copy.creditsDesc}
              </p>

              <div className="mt-6 flex items-baseline gap-2 border-b border-border/70 pb-6">
                <span className="font-display text-4xl font-[var(--heading-weight)] tracking-tight text-foreground tabular-nums">
                  {localizedPrice(creditsOffer)}
                </span>
                <span className="text-xs text-muted-foreground">{derived.creditsLabel}</span>
              </div>

              <ul className="my-6 flex-1 space-y-3 text-sm text-foreground/90">
                {(creditsDisplay?.features?.length ? creditsDisplay.features : derived.creditsFeatures).map(item => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <a
                href={offerHref(creditsOffer.sku, creditsCheckout)}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-button)] border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent"
              >
                <span>{creditsCheckout ? copy.creditsCta : copy.sampleWaitlistCta}</span>
              </a>
            </article>
          )}

          {derived.visibleOffers.feature && featureOffer && (
            <article
              className="flex flex-col bg-card p-7 text-card-foreground"
              style={{
                borderRadius: 'var(--radius-card)',
                borderWidth: 'var(--card-border-width)',
                borderStyle: 'solid',
                borderColor: 'var(--card-border-color)',
                boxShadow: 'var(--card-shadow)',
              }}
            >
              <div className="mb-4">
                <span className="inline-flex items-center rounded-[var(--radius-badge)] bg-accent px-2.5 py-0.5 text-xs font-medium text-foreground">
                  {copy.featureTag}
                  {!featureCheckout ? ` · ${copy.sampleBadge}` : ''}
                </span>
              </div>
              <h3 className="font-display text-xl font-[var(--heading-weight)] tracking-tight text-foreground">
                {featureDisplay?.name ?? copy.featureName}
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                {featureDisplay?.description ?? copy.featureDesc}
              </p>

              <div className="mt-6 flex items-baseline gap-2 border-b border-border/70 pb-6">
                <span className="font-display text-4xl font-[var(--heading-weight)] tracking-tight text-foreground tabular-nums">
                  {localizedPrice(featureOffer)}
                </span>
                <span className="text-xs text-muted-foreground">{copy.oneTime}</span>
              </div>

              <ul className="my-6 flex-1 space-y-3 text-sm text-foreground/90">
                {(featureDisplay?.features?.length ? featureDisplay.features : derived.featureFeatures).map(item => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <a
                href={offerHref(featureOffer.sku, featureCheckout)}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-button)] border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent"
              >
                <span>{featureCheckout ? copy.featureCta : copy.sampleWaitlistCta}</span>
              </a>
            </article>
          )}
          </div>
        </ScrollReveal>

        <p className="mt-8 text-center text-xs leading-relaxed text-muted-foreground">
          {liveCheckoutEnabled ? copy.commerceReadyNote : copy.commercePendingNote}
        </p>
      </div>
    </section>
  )
}

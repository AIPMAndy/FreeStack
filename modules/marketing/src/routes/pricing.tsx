import { createFileRoute } from '@tanstack/react-router'
import { PricingBlock } from '../blocks/pricing'
import { marketingCopy } from '../marketing/i18n'
import { getLivePricingConfig } from '../marketing/live-pricing.functions'
import { hasCommerceModule, MarketingLayout, useMarketingLocale } from '../marketing/MarketingLayout'
import { derivePricingMetaDescription, derivePricingView, publicPricingConfig } from '../marketing/pricing-config'
import { routeHead } from '../route-head'
import { officialDemo, siteSeo, testProtection } from '../studio/site'

export const Route = createFileRoute('/pricing')({
  loader: () => getLivePricingConfig(),
  head: ({ match, loaderData }) => {
    const pricing = loaderData ?? publicPricingConfig
    return routeHead({
      match,
      title: `Pricing · ${siteSeo.siteName || 'Launch Studio'}`,
      description: derivePricingMetaDescription(pricing),
      siteName: siteSeo.siteName,
      siteUrl: siteSeo.siteUrl,
      canonicalPath: '/pricing',
      ogImage: siteSeo.ogImage,
      twitterCard: siteSeo.twitterCard,
      robots: { officialDemo, testProtection },
    }, locale => {
      const copy = marketingCopy(locale)
      return {
        title: `${copy.nav.pricing} · ${siteSeo.siteName || 'Launch Studio'}`,
        description: derivePricingView(pricing, copy.pricing, locale).subtitle,
      }
    })
  },
  component: PricingPage,
})

function PricingPage() {
  const pricingConfig = Route.useLoaderData() ?? publicPricingConfig
  const { locale, chooseLocale, copy } = useMarketingLocale()

  return (
    <MarketingLayout active="pricing" locale={locale} chooseLocale={chooseLocale} copy={copy}>
      <PricingBlock
        config={pricingConfig}
        copy={copy.pricing}
        locale={locale}
        hasCommerce={hasCommerceModule}
        headingAs="h1"
      />
    </MarketingLayout>
  )
}

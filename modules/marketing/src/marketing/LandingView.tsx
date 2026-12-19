import { CtaBlock, FaqBlock, FeaturesBlock, HeroBlock, WorkflowBlock } from '../blocks'
import { defaultStudioPath, MarketingLayout, normalizeStudioPath, useMarketingLocale } from './MarketingLayout'

/**
 * Reusable localized landing page view composed from replaceable blocks (`src/blocks/*`).
 * Mounted at `/landing` by default so an existing studio homepage at `/` stays untouched.
 * To make this your homepage, render `<LandingView />` from `src/routes/index.tsx`;
 * the interactive studio remains reachable at `/studio` (or your custom `studioPath`).
 */
export function LandingView({ studioPath = defaultStudioPath }: { studioPath?: string } = {}) {
  const { locale, chooseLocale, copy } = useMarketingLocale()
  const suffix = `?lang=${locale}`
  const studioHref = normalizeStudioPath(studioPath) + suffix

  return (
    <MarketingLayout
      active="landing"
      locale={locale}
      chooseLocale={chooseLocale}
      copy={copy}
      studioPath={studioPath}
    >
      <HeroBlock copy={copy.hero} locale={locale} studioHref={studioHref} />

      <FeaturesBlock
        title={copy.featuresTitle}
        subtitle={copy.featuresSubtitle}
        items={copy.features}
      />

      <WorkflowBlock
        title={copy.workflowTitle}
        subtitle={copy.workflowSubtitle}
        steps={copy.workflow}
      />

      <FaqBlock title={copy.faqTitle} items={copy.faq} />

      <CtaBlock copy={copy.ctaBanner} locale={locale} studioHref={studioHref} />
    </MarketingLayout>
  )
}

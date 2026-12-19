import { createFileRoute } from '@tanstack/react-router'
import { LandingView } from '../marketing/LandingView'
import { routeHead } from '../route-head'
import { marketingCopy } from '../marketing/i18n'
import { officialDemo, siteSeo, testProtection } from '../studio/site'

export const Route = createFileRoute('/landing')({
  head: ({ match }) => routeHead({
    match,
    title: `${siteSeo.siteName || 'Launch Studio'} · Overview`,
    description: siteSeo.description || 'Edge-native AI product storefront and interactive studio.',
    siteName: siteSeo.siteName,
    siteUrl: siteSeo.siteUrl,
    canonicalPath: '/landing',
    ogImage: siteSeo.ogImage,
    twitterCard: siteSeo.twitterCard,
    robots: { officialDemo, testProtection },
  }, locale => {
    const copy = marketingCopy(locale)
    return { title: copy.nav.landing + ' · ' + (siteSeo.siteName || 'Launch Studio'), description: copy.hero.subtitle }
  }),
  component: LandingView,
})

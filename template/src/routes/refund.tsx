import { createFileRoute } from '@tanstack/react-router'
import { LegalPage } from '../legal/LegalPage'
import { routeHead } from '../route-head'
import { getLegalDocument } from '../legal/content'
import { officialDemo, siteSeo, testProtection } from '../studio/site'

export const Route = createFileRoute('/refund')({
  head: ({ match }) => routeHead({
    match,
    title: `Refund Policy · ${siteSeo.siteName || 'Launch Studio'}`,
    description: 'Refund policy for subscriptions, credit packs, and one-time purchases.',
    siteName: siteSeo.siteName,
    siteUrl: siteSeo.siteUrl,
    canonicalPath: '/refund',
    ogImage: siteSeo.ogImage,
    twitterCard: siteSeo.twitterCard,
    robots: { officialDemo, testProtection },
  }, locale => {
    const doc = getLegalDocument(locale, 'refund')
    return { title: doc.title + ' · ' + (siteSeo.siteName || 'Launch Studio'), description: doc.subtitle }
  }),
  component: () => <LegalPage kind="refund" />,
})

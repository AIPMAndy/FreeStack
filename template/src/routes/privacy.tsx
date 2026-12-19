import { createFileRoute } from '@tanstack/react-router'
import { LegalPage } from '../legal/LegalPage'
import { routeHead } from '../route-head'
import { getLegalDocument } from '../legal/content'
import { officialDemo, siteSeo, testProtection } from '../studio/site'

export const Route = createFileRoute('/privacy')({
  head: ({ match }) => routeHead({
    match,
    title: `Privacy Policy · ${siteSeo.siteName || 'Launch Studio'}`,
    description: 'Privacy Policy and data handling practices.',
    siteName: siteSeo.siteName,
    siteUrl: siteSeo.siteUrl,
    canonicalPath: '/privacy',
    ogImage: siteSeo.ogImage,
    twitterCard: siteSeo.twitterCard,
    robots: { officialDemo, testProtection },
  }, locale => {
    const doc = getLegalDocument(locale, 'privacy')
    return { title: doc.title + ' · ' + (siteSeo.siteName || 'Launch Studio'), description: doc.subtitle }
  }),
  component: () => <LegalPage kind="privacy" />,
})

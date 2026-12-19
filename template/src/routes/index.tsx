import { createFileRoute } from '@tanstack/react-router'
import { routeHead } from '../route-head'
import { resolveHeadOrigin } from '../seo'
import { officialDemo, siteSeo, testProtection } from '../studio/site'
import { StudioApp } from '../studio/StudioApp'

const defaultTitle = officialDemo ? 'FreeStack' : (siteSeo.title || 'Launch Studio')

export const Route = createFileRoute('/')({
  head: ({ match }) => {
    const head = routeHead({
      match,
      title: defaultTitle,
      siteName: officialDemo ? 'FreeStack' : (siteSeo.siteName || defaultTitle),
      description: siteSeo.description,
      siteUrl: siteSeo.siteUrl,
      canonicalPath: '/',
      ogImage: siteSeo.ogImage,
      twitterCard: siteSeo.twitterCard,
      robots: { officialDemo, testProtection },
    })
    const origin = resolveHeadOrigin(siteSeo.siteUrl)
    if (!origin) return head
    const siteName = officialDemo ? 'FreeStack' : (siteSeo.siteName || defaultTitle)
    const jsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'Organization', '@id': `${origin}/#organization`, name: siteName, url: `${origin}/` },
        {
          '@type': 'WebSite',
          '@id': `${origin}/#website`,
          name: siteName,
          url: `${origin}/`,
          publisher: { '@id': `${origin}/#organization` },
        },
      ],
    }).replace(/</g, '\\u003c')
    return { ...head, scripts: [{ type: 'application/ld+json', children: jsonLd }] }
  },
  component: StudioApp,
  headers: () => ({ 'Cache-Control': 'private, no-store', Vary: 'Accept-Language' }),
})

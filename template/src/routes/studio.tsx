import { createFileRoute } from '@tanstack/react-router'
import { buildHeadMeta } from '../seo'
import { officialDemo, siteSeo, testProtection } from '../studio/site'
import { StudioApp } from '../studio/StudioApp'

const defaultTitle = officialDemo ? 'FreeStack' : (siteSeo.title || 'Launch Studio')

export const Route = createFileRoute('/studio')({
  head: () => buildHeadMeta({
    title: `Studio · ${officialDemo ? 'FreeStack' : (siteSeo.siteName || defaultTitle)}`,
    siteName: officialDemo ? 'FreeStack' : (siteSeo.siteName || defaultTitle),
    description: siteSeo.description,
    siteUrl: siteSeo.siteUrl,
    canonicalPath: '/studio',
    ogImage: siteSeo.ogImage,
    twitterCard: siteSeo.twitterCard,
    robots: { officialDemo, testProtection },
  }),
  component: StudioApp,
  headers: () => ({ 'Cache-Control': 'private, no-store', Vary: 'Accept-Language' }),
})

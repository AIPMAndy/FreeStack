import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { buildHeadMeta } from '../seo'
import { initialLocale } from '../studio/locale'
import { officialDemo, siteSeo, testProtection } from '../studio/site'
import styles from '../style.css?url'

const defaultTitle = officialDemo ? 'a7S Builder' : (siteSeo.title || 'Launch Studio')

export const Route = createRootRoute({
  head: () => {
    const seo = buildHeadMeta({
      title: defaultTitle,
      siteName: officialDemo ? 'a7S Builder' : (siteSeo.siteName || defaultTitle),
      description: siteSeo.description,
      siteUrl: siteSeo.siteUrl,
      canonicalPath: '/',
      ogImage: siteSeo.ogImage,
      twitterCard: siteSeo.twitterCard,
      robots: { officialDemo, testProtection },
    })
    return {
      meta: [
        { charSet: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        ...seo.meta,
      ],
      links: [
        { rel: 'stylesheet', href: styles },
        ...seo.links,
      ],
    }
  },
  shellComponent: Document,
  notFoundComponent: () => <main><h1>Page not found</h1><a href="/">{defaultTitle}</a></main>,
})

function Document({ children }: { children: ReactNode }) {
  return <html lang={initialLocale()}>
    <head><HeadContent /></head>
    <body>{children}<Scripts /></body>
  </html>
}

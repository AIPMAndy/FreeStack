import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { SupportChatWidget } from '../components/site/SupportChatWidget'
import { ViewAsBannerProvider } from '../components/site/ViewAsBanner'
import { ThemePreviewDock } from '../components/ThemePreviewDock'
import { Toaster } from '../components/ui/sonner'
import { PublicSiteConfigProvider } from '../kernel/public-config-context'
import { ModuleRootProviders, ModuleRootSlots } from '../kernel/root-slots'
import { initialLocale } from '../studio/locale'
import { officialDemo, siteSeo, siteTheme } from '../studio/site'
import styles from '../style.css?url'
import { buildThemeBootstrapScript, resolveInitialTheme } from '../theme'

const defaultTitle = officialDemo ? 'FreeStack' : (siteSeo.title || 'Launch Studio')
const initialTheme = resolveInitialTheme(siteTheme, officialDemo)
const themeScript = buildThemeBootstrapScript(initialTheme.preset, initialTheme.mode, officialDemo)

function ThemeRuntimeEffects() {
  return <ThemePreviewDock />
}

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: defaultTitle },
    ],
    links: [
      { rel: 'stylesheet', href: styles },
    ],
    scripts: [
      { children: themeScript },
    ],
  }),
  shellComponent: Document,
  notFoundComponent: () => (
    <main className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)]">
        Page not found
      </h1>
      <a className="text-sm font-medium text-primary-ink underline underline-offset-4" href="/">
        {defaultTitle}
      </a>
    </main>
  ),
})

function Document({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      }),
  )

  return (
    <html
      lang={initialLocale()}
      data-preset={initialTheme.preset}
      data-theme={initialTheme.htmlTheme ?? initialTheme.defaultPolarity}
      suppressHydrationWarning
    >
      <head>
        <HeadContent />
      </head>
      <body>
        <QueryClientProvider client={queryClient}>
          <PublicSiteConfigProvider
            fallback={{
              brandName: defaultTitle,
              siteTitle: defaultTitle,
              siteSubtitle: siteSeo.description,
            }}
          >
            <ViewAsBannerProvider>
              <ModuleRootProviders>
                <ModuleRootSlots slot="nav" />
                {children}
                <ModuleRootSlots slot="footer" />
              </ModuleRootProviders>
              <ThemeRuntimeEffects />
              <SupportChatWidget />
            </ViewAsBannerProvider>
          </PublicSiteConfigProvider>
          <Toaster />
        </QueryClientProvider>
        <Scripts />
      </body>
    </html>
  )
}

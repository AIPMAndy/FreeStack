import { useLocation } from '@tanstack/react-router'
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { initAnalytics } from '../analytics'
import { SiteFooter } from '../components/site/SiteFooter'
import { SiteHeader } from '../components/site/SiteHeader'
import type { Locale } from '../i18n'
import { publicHref, publicLocale, switchPublicLocale } from '../locale-paths'
import { routeLanguage } from '../route-head'
import { initialLocale, supportedLanguage } from '../studio/locale'
import { marketingCopy, type MarketingCopy } from './i18n'
import { Link, marketingLinkProps } from './links'
import './marketing.css'

const commerceModules = import.meta.glob('../commerce/navigation.tsx', { eager: true })
export const hasCommerceModule = Object.keys(commerceModules).length > 0
export const defaultStudioPath = '/studio'

export function normalizeStudioPath(path?: string): string {
  if (!path) return defaultStudioPath
  const trimmed = path.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return defaultStudioPath
  return trimmed
}

// Route components remount on Back. Capture the original client document
// language before any selector edits <html lang>, never across SSR requests.
const documentLocale = typeof document === 'undefined' ? undefined : initialLocale()

export function useMarketingLocale() {
  const route = useLocation()
  const [locale, setLocale] = useState(() => documentLocale ?? initialLocale())

  useEffect(() => {
    const url = new URL(route.publicHref, window.location.origin)
    const requested = publicLocale(url) ?? routeLanguage(route)
    try {
      const preferred = requested ?? supportedLanguage(window.localStorage.getItem('starter.language'))
      setLocale(preferred ?? documentLocale ?? 'en')
    } catch {
      setLocale(documentLocale ?? 'en')
    }
  }, [route])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  function chooseLocale(next: Locale) {
    if (switchPublicLocale(next)) return
    setLocale(next)
    const url = new URL(location.href)
    url.searchParams.set('lang', next)
    history.replaceState(history.state, '', url)
    try {
      window.localStorage.setItem('starter.language', next)
    } catch { /* Optional browser preference. */ }
  }

  return { locale, chooseLocale, copy: marketingCopy(locale) }
}

export function MarketingLayout({
  active,
  locale,
  chooseLocale,
  copy,
  studioPath = defaultStudioPath,
  children,
}: {
  active: 'landing' | 'pricing' | 'blog' | 'changelog' | 'waitlist'
  locale: Locale
  chooseLocale: (next: Locale) => void
  copy: MarketingCopy
  studioPath?: string
  children: ReactNode
}) {
  const suffix = `?lang=${locale}`
  const studioHref = normalizeStudioPath(studioPath) + suffix

  useEffect(() => {
    const controller = new AbortController()
    void initAnalytics({ signal: controller.signal })
    return () => controller.abort()
  }, [])

  const navItems = (['landing', 'pricing', 'blog', 'changelog', 'waitlist'] as const).map(id => {
    const to = `/${id}` as const
    return {
      id, label: copy.nav[id], href: publicHref(to, locale), active: active === id,
      renderLink: (props: Pick<ComponentProps<'a'>, 'children' | 'className' | 'aria-current' | 'onClick'>) =>
        <Link to={to} {...marketingLinkProps(locale)} {...props} />,
    }
  })
  const brand = { brandHref: navItems[0].href, renderBrandLink: navItems[0].renderLink }

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <SiteHeader
        locale={locale}
        onLocaleChange={chooseLocale}
        {...brand}
        navItems={navItems}
        primaryCta={{ label: copy.nav.studio, href: studioHref }}
        hasCommerce={hasCommerceModule}
        accountLabel={copy.nav.account}
      />

      <main className="flex-1">{children}</main>

      <SiteFooter
        locale={locale}
        tagline={copy.footer.tagline}
        productLinks={navItems}
        legalLabels={{
          privacy: copy.footer.privacy,
          terms: copy.footer.terms,
          refund: copy.footer.refund,
        }}
      />
    </div>
  )
}

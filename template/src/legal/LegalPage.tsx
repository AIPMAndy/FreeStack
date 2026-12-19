import { useEffect, useState } from 'react'
import { SiteFooter } from '../components/site/SiteFooter'
import { SiteHeader, type SiteNavItem } from '../components/site/SiteHeader'
import type { Locale } from '../i18n'
import { usePublicSiteConfig } from '../kernel/public-config-context'
import { publicHref, publicLocale, switchPublicLocale } from '../locale-paths'
import { initialLocale, supportedLanguage } from '../studio/locale'
import { officialDemo } from '../studio/site'
import { getLegalDocument, legalUi, type LegalDocumentKind } from './content'
import './legal.css'

export function LegalPage({ kind }: { kind: LegalDocumentKind }) {
  const [locale, setLocale] = useState<Locale>(initialLocale)
  const site = usePublicSiteConfig()

  useEffect(() => {
    try {
      const requested = publicLocale(new URL(location.href)) ?? supportedLanguage(new URLSearchParams(location.search).get('lang'))
      const preferred = requested ?? supportedLanguage(window.localStorage.getItem('starter.language'))
      if (preferred) setLocale(preferred)
    } catch { /* Optional browser preference. */ }
  }, [])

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

  const ui = legalUi[locale]
  const brandReady = !officialDemo && Boolean(site.brandName.trim()) && site.brandName.trim() !== 'Launch Studio'
  const emailReady = !officialDemo && Boolean(site.supportEmail)
  const readyWhiteLabel = officialDemo || (brandReady && emailReady)
  const doc = getLegalDocument(locale, kind, {
    brandName: officialDemo ? 'FreeStack' : site.brandName,
    supportEmail: officialDemo ? null : site.supportEmail,
  })

  const navItems: readonly SiteNavItem[] = [
    { id: 'home', label: ui.home, href: publicHref('/', locale) },
    { id: 'privacy', label: ui.privacy, href: publicHref('/privacy', locale), active: kind === 'privacy' },
    { id: 'terms', label: ui.terms, href: publicHref('/terms', locale), active: kind === 'terms' },
    { id: 'refund', label: ui.refund, href: publicHref('/refund', locale), active: kind === 'refund' },
  ]

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <SiteHeader
        locale={locale}
        onLocaleChange={chooseLocale}
        brandHref={publicHref('/', locale)}
        navItems={navItems}
      />

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-16">
        {!readyWhiteLabel && (
          <span className="inline-flex items-center rounded-[var(--radius-badge)] bg-accent px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
            {ui.badge}
          </span>
        )}
        <h1 className="mt-4 font-display text-3xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground sm:text-4xl">
          {doc.title}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {doc.subtitle} · {doc.effectiveLabel}
        </p>

        {!readyWhiteLabel && (
          <aside
            role="note"
            className="mt-6 rounded-[var(--radius-card)] border border-border bg-muted/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground"
          >
            {doc.templateNotice}
          </aside>
        )}

        <div className="mt-10 space-y-8">
          {doc.sections.map(section => (
            <section key={section.heading} className="space-y-3">
              <h2 className="font-display text-xl font-[var(--heading-weight)] tracking-tight text-foreground">
                {section.heading}
              </h2>
              {section.paragraphs.map(paragraph => (
                <p key={paragraph} className="text-[15px] leading-relaxed text-foreground/85">
                  {paragraph}
                </p>
              ))}
            </section>
          ))}
        </div>
      </main>

      <SiteFooter
        locale={locale}
        tagline={readyWhiteLabel ? (site.siteSubtitle || doc.subtitle) : ui.footerHint}
        legalLabels={{
          privacy: ui.privacy,
          terms: ui.terms,
          refund: ui.refund,
        }}
      />
    </div>
  )
}

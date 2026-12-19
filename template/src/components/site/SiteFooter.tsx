import { Mail } from 'lucide-react'
import type { Locale } from '../../i18n'
import { usePublicSiteConfig } from '../../kernel/public-config-context'
import { publicHref } from '../../locale-paths'
import { officialDemo } from '../../studio/site'
import { type RenderSiteLink, SiteLink } from './SiteLink'

export interface SiteFooterLink {
  readonly label: string
  readonly href: string
  readonly renderLink?: RenderSiteLink
}

export interface SiteFooterProps {
  readonly locale: Locale
  readonly tagline: string
  readonly productLinks?: readonly SiteFooterLink[]
  readonly legalLabels: {
    readonly privacy: string
    readonly terms: string
    readonly refund: string
  }
}

const COLUMN_TITLES: Record<Locale, { product: string; legal: string }> = {
  en: { product: 'Product', legal: 'Legal' },
  zh: { product: '产品', legal: '法律与合规' },
  ja: { product: '製品', legal: '法務情報' },
  ko: { product: '제품', legal: '법적 고지' },
  de: { product: 'Produkt', legal: 'Rechtliches' },
  fr: { product: 'Produit', legal: 'Mentions légales' },
  es: { product: 'Producto', legal: 'Legal' },
  pt: { product: 'Produto', legal: 'Legal' },
}

export function SiteFooter({ locale, tagline, productLinks = [], legalLabels }: SiteFooterProps) {
  const site = usePublicSiteConfig()
  const brandName = officialDemo ? 'FreeStack' : site.brandName
  const titles = COLUMN_TITLES[locale] ?? COLUMN_TITLES.en
  const year = new Date().getFullYear()

  return (
    <footer className="mt-auto border-t border-border/80 bg-card/30">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <div className="grid gap-10 md:grid-cols-[minmax(0,1.6fr)_repeat(2,minmax(0,1fr))]">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              {!officialDemo && site.brandLogoUrl ? (
                <img src={site.brandLogoUrl} alt="" className="h-5 w-auto max-w-24 object-contain" />
              ) : null}
              <span className="font-display text-sm font-[var(--heading-weight)] tracking-tight text-foreground">
                {brandName}
              </span>
            </div>
            <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">{tagline}</p>
            {!officialDemo && site.supportEmail && (
              <a
                href={`mailto:${site.supportEmail}`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <Mail className="size-3.5" aria-hidden="true" />
                <span>{site.supportEmail}</span>
              </a>
            )}
          </div>

          {productLinks.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {titles.product}
              </h2>
              <ul className="space-y-2 text-sm">
                {productLinks.map(item => (
                  <li key={item.href}>
                    <SiteLink
                      href={item.href}
                      renderLink={item.renderLink}
                      className="text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {item.label}
                    </SiteLink>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {titles.legal}
            </h2>
            <nav aria-label={titles.legal}>
              <ul className="space-y-2 text-sm">
                <li>
                  <a
                    href={publicHref('/privacy', locale)}
                    className="text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {legalLabels.privacy}
                  </a>
                </li>
                <li>
                  <a
                    href={publicHref('/terms', locale)}
                    className="text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {legalLabels.terms}
                  </a>
                </li>
                <li>
                  <a
                    href={publicHref('/refund', locale)}
                    className="text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {legalLabels.refund}
                  </a>
                </li>
              </ul>
            </nav>
          </div>
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-6 text-xs text-muted-foreground">
          <span>
            © {year} {brandName}
          </span>
        </div>
      </div>
    </footer>
  )
}

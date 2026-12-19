import { ChevronDown, Globe, Menu, Moon, Sun, User, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { languageNames, type Locale } from '../../i18n'
import { usePublicSiteConfig } from '../../kernel/public-config-context'
import { cn } from '../../lib/cn'
import { officialDemo } from '../../studio/site'
import { applyThemeMode, resolveEffectiveColorScheme } from '../../theme'
import { type RenderSiteLink, SiteLink } from './SiteLink'

export interface SiteNavItem {
  readonly id: string
  readonly label: string
  readonly href: string
  readonly renderLink?: RenderSiteLink
  readonly active?: boolean
}

export interface SiteHeaderProps {
  readonly locale: Locale
  readonly onLocaleChange: (next: Locale) => void
  readonly brandHref: string
  readonly renderBrandLink?: RenderSiteLink
  readonly navItems: readonly SiteNavItem[]
  readonly primaryCta?: { readonly label: string; readonly href: string }
  readonly hasCommerce?: boolean
  readonly accountLabel?: string
  readonly signInLabel?: string
  readonly navAriaLabel?: string
}

const SIGN_IN_LABELS: Record<Locale, string> = {
  en: 'Sign in',
  zh: '登录',
  ja: 'ログイン',
  ko: '로그인',
  de: 'Anmelden',
  fr: 'Se connecter',
  es: 'Iniciar sesión',
  pt: 'Entrar',
}

const HEADER_A11Y: Record<Locale, { light: string; dark: string; language: string; openMenu: string; nav: string }> = {
  en: { light: 'Switch to light mode', dark: 'Switch to dark mode', language: 'Language', openMenu: 'Open navigation menu', nav: 'Site navigation' },
  zh: { light: '切换到浅色模式', dark: '切换到深色模式', language: '语言', openMenu: '打开导航菜单', nav: '网站导航' },
  ja: { light: 'ライトモードに切替', dark: 'ダークモードに切替', language: '言語', openMenu: 'ナビゲーションを開く', nav: 'サイトナビゲーション' },
  ko: { light: '라이트 모드로 전환', dark: '다크 모드로 전환', language: '언어', openMenu: '메뉴 열기', nav: '사이트 탐색' },
  de: { light: 'Zum hellen Modus wechseln', dark: 'Zum dunklen Modus wechseln', language: 'Sprache', openMenu: 'Navigationsmenü öffnen', nav: 'Website-Navigation' },
  fr: { light: 'Passer en mode clair', dark: 'Passer en mode sombre', language: 'Langue', openMenu: 'Ouvrir le menu', nav: 'Navigation du site' },
  es: { light: 'Cambiar a modo claro', dark: 'Cambiar a modo oscuro', language: 'Idioma', openMenu: 'Abrir menú de navegación', nav: 'Navegación del sitio' },
  pt: { light: 'Mudar para modo claro', dark: 'Mudar para modo escuro', language: 'Idioma', openMenu: 'Abrir menu de navegação', nav: 'Navegação do site' },
}

function BrandMark({ name, logoUrl, official = false }: { readonly name: string; readonly logoUrl: string | null; readonly official?: boolean }) {
  if (logoUrl) {
    return (
      <span className="inline-flex items-center gap-2.5">
        <img src={logoUrl} alt="" className="h-6 w-auto max-w-28 object-contain" />
        <span className="font-display text-[15px] font-[var(--heading-weight)] tracking-tight text-foreground">
          {name}
        </span>
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-2">
      <span
        aria-hidden="true"
        className="inline-flex size-6 items-center justify-center rounded-[var(--radius-sm)] bg-primary text-xs font-semibold text-primary-foreground shadow-xs"
      >
        {official ? (
          <svg aria-hidden="true" viewBox="0 0 20 20" width="13" height="13" fill="currentColor">
            <path d="M10 2.5 18 9.2l-2.6 2.1L10 6.8 4.6 11.3 2 9.2 10 2.5Zm0 6.2 8 6.7-2.6 2.1L10 13l-5.4 4.5L2 15.4l8-6.7Z" />
          </svg>
        ) : (
          <span>{Array.from(name.trim())[0]?.toUpperCase() || 'A'}</span>
        )}
      </span>
      <span className="font-display text-[15px] font-[var(--heading-weight)] tracking-tight text-foreground">
        {name}
      </span>
    </span>
  )
}

export function SiteHeader({
  locale,
  onLocaleChange,
  brandHref,
  renderBrandLink,
  navItems,
  primaryCta,
  hasCommerce = false,
  accountLabel = 'Account',
  signInLabel,
  navAriaLabel,
}: SiteHeaderProps) {
  const site = usePublicSiteConfig()
  const a11y = HEADER_A11Y[locale] ?? HEADER_A11Y.en
  const resolvedNavAria = navAriaLabel ?? a11y.nav
  const detailsRef = useRef<HTMLDetailsElement | null>(null)
  const summaryRef = useRef<HTMLElement | null>(null)
  const [dark, setDark] = useState(false)
  const [authState, setAuthState] = useState<'unknown' | 'signed_in' | 'signed_out'>('unknown')

  const closeMobileMenu = useCallback((restoreFocus = false) => {
    const el = detailsRef.current
    if (el?.open) {
      el.open = false
      if (restoreFocus) summaryRef.current?.focus()
    }
  }, [])

  useEffect(() => {
    const syncScheme = () => setDark(resolveEffectiveColorScheme() === 'dark')
    syncScheme()
    window.addEventListener('a7s:theme-changed', syncScheme)
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', syncScheme)
    return () => {
      window.removeEventListener('a7s:theme-changed', syncScheme)
      mq?.removeEventListener?.('change', syncScheme)
    }
  }, [])

  // Progressive enhancement for the zero-JS <details> mobile drawer: Escape key, viewport resize, and route change.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && detailsRef.current?.open) {
        event.preventDefault()
        closeMobileMenu(true)
      }
    }
    const desktopMq = window.matchMedia?.('(min-width: 768px)')
    const onDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) closeMobileMenu(false)
    }
    const onPopState = () => closeMobileMenu(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('popstate', onPopState)
    desktopMq?.addEventListener?.('change', onDesktop)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('popstate', onPopState)
      desktopMq?.removeEventListener?.('change', onDesktop)
    }
  }, [closeMobileMenu])

  // Close mobile drawer when active nav target changes (SPA navigation).
  const activeKey = navItems.find(item => item.active)?.id ?? ''
  const navSignature = `${activeKey}:${locale}`
  useEffect(() => {
    if (navSignature) closeMobileMenu(false)
  }, [navSignature, closeMobileMenu])

  // Fetch initial commerce session state & sync live across tabs via BroadcastChannel.
  useEffect(() => {
    if (!hasCommerce || officialDemo) return
    let activeController: AbortController | null = null
    const refreshSession = () => {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      void fetch('/api/commerce/status?session=1', {
        signal: controller.signal,
        credentials: 'same-origin',
        cache: 'no-store',
      })
        .then(res => (res.ok ? (res.json() as Promise<{ signedIn?: boolean }>) : null))
        .then(data => {
          if (!controller.signal.aborted) {
            setAuthState(data?.signedIn === true ? 'signed_in' : 'signed_out')
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setAuthState('signed_out')
        })
    }
    refreshSession()

    const bus = typeof BroadcastChannel === 'function' ? new BroadcastChannel('starter:account-changed') : null
    if (bus) bus.onmessage = refreshSession
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'starter:account-changed') refreshSession()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      activeController?.abort()
      bus?.close()
      window.removeEventListener('storage', onStorage)
    }
  }, [hasCommerce])

  function toggleTheme() {
    if (officialDemo) return
    const next = dark ? 'light' : 'dark'
    applyThemeMode(next)
    setDark(!dark)
  }

  const brandName = officialDemo ? 'FreeStack' : site.brandName
  const authHref = authState === 'signed_in' ? `/account?lang=${locale}` : `/sign-in?lang=${locale}`
  const resolvedAuthLabel =
    authState === 'signed_in' ? accountLabel : (signInLabel ?? SIGN_IN_LABELS[locale] ?? 'Sign in')

  return (
    <header className="sticky top-[var(--top-banner-h,0px)] z-40 border-b border-border/75">
      {/* Separate backdrop layer so backdrop-filter never traps fixed mobile drawer descendants inside <header>. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-background/85 backdrop-blur-md" />
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:h-16 sm:px-6">
        <SiteLink
          href={brandHref}
          renderLink={renderBrandLink}
          className="inline-flex shrink-0 items-center rounded-[var(--radius-sm)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <BrandMark name={brandName} logoUrl={officialDemo ? null : site.brandLogoUrl} official={officialDemo} />
        </SiteLink>

        <nav className="hidden items-center gap-1 md:flex" aria-label={resolvedNavAria}>
          {navItems.map(item => (
            <SiteLink
              key={item.id}
              href={item.href}
              renderLink={item.renderLink}
              aria-current={item.active ? 'page' : undefined}
              className={cn(
                'inline-flex h-8 items-center rounded-[var(--radius-button)] px-3 text-[13.5px] font-medium transition-colors',
                item.active
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              {item.label}
            </SiteLink>
          ))}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          {!officialDemo && (
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={dark ? a11y.light : a11y.dark}
              className="inline-flex size-8 items-center justify-center rounded-[var(--radius-button)] border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {dark ? <Sun className="size-4" aria-hidden="true" /> : <Moon className="size-4" aria-hidden="true" />}
            </button>
          )}

          <label className="relative inline-flex h-8 items-center rounded-[var(--radius-button)] border border-border/80 bg-card/60 px-2 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground">
            <Globe className="mr-1.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="sr-only">{a11y.language}</span>
            <select
              aria-label={a11y.language}
              value={locale}
              onChange={event => onLocaleChange(event.target.value as Locale)}
              className="cursor-pointer appearance-none bg-transparent pr-5 text-xs font-medium text-foreground outline-none"
            >
              {Object.entries(languageNames).map(([code, label]) => (
                <option key={code} value={code} className="bg-popover text-popover-foreground">
                  {label}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 size-3.5 text-muted-foreground" aria-hidden="true" />
          </label>

          {hasCommerce && (
            <a
              href={authHref}
              className="inline-flex h-8 min-w-[5.75rem] items-center justify-center gap-1.5 rounded-[var(--radius-button)] border border-border bg-card px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-accent"
            >
              {authState === 'signed_in' && <User className="size-3.5 text-muted-foreground" aria-hidden="true" />}
              <span>{resolvedAuthLabel}</span>
            </a>
          )}

          {primaryCta && (
            <a
              href={primaryCta.href}
              className="inline-flex h-8 items-center justify-center rounded-[var(--radius-button)] bg-primary px-3.5 text-[13px] font-medium text-primary-foreground shadow-[var(--button-primary-shadow)] transition-opacity hover:opacity-90"
            >
              <span>{primaryCta.label}</span>
            </a>
          )}
        </div>

        <div className="flex items-center gap-1.5 md:hidden">
          {!officialDemo && (
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={dark ? a11y.light : a11y.dark}
              className="inline-flex size-11 items-center justify-center rounded-[var(--radius-button)] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {dark ? <Sun className="size-4" aria-hidden="true" /> : <Moon className="size-4" aria-hidden="true" />}
            </button>
          )}

          {/* Zero-JS native <details> mobile navigation menu (works at 0ms before hydration). */}
          <details ref={detailsRef} className="group md:hidden">
            <summary
              ref={summaryRef}
              aria-label={a11y.openMenu}
              className="flex size-11 cursor-pointer list-none items-center justify-center rounded-[var(--radius-button)] border border-border/80 bg-card text-foreground transition-colors hover:bg-accent [&::-webkit-details-marker]:hidden"
            >
              <Menu className="size-5 group-open:hidden" aria-hidden="true" />
              <X className="hidden size-5 group-open:block" aria-hidden="true" />
            </summary>

            {/* Backdrop overlay — clicking dismisses the drawer after hydration */}
            <div
              aria-hidden="true"
              onClick={() => closeMobileMenu(false)}
              className="fixed inset-x-0 bottom-0 top-[calc(3.5rem+var(--top-banner-h,0px))] z-40 bg-black/35 backdrop-blur-xs sm:top-[calc(4rem+var(--top-banner-h,0px))]"
            />

            <div className="fixed inset-x-0 top-[calc(3.5rem+var(--top-banner-h,0px))] z-50 border-b border-border bg-popover/98 p-4 shadow-2xl backdrop-blur-xl sm:top-[calc(4rem+var(--top-banner-h,0px))]">
              <nav className="flex flex-col gap-1" aria-label={resolvedNavAria}>
                {navItems.map(item => (
                  <SiteLink
                    key={item.id}
                    href={item.href}
                    renderLink={item.renderLink}
                    aria-current={item.active ? 'page' : undefined}
                    onClick={() => closeMobileMenu(false)}
                    className={cn(
                      'flex min-h-11 items-center rounded-[var(--radius-button)] px-3 text-sm font-medium transition-colors',
                      item.active
                        ? 'bg-accent text-foreground'
                        : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                    )}
                  >
                    {item.label}
                  </SiteLink>
                ))}
              </nav>

              <div className="mt-3 border-t border-border pt-3">
                <label className="relative flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Globe className="size-3.5" aria-hidden="true" />
                    {a11y.language}
                  </span>
                  <span className="relative inline-flex items-center">
                    <select
                      aria-label={a11y.language}
                      value={locale}
                      onChange={event => {
                        onLocaleChange(event.target.value as Locale)
                        closeMobileMenu(false)
                      }}
                      className="min-h-11 cursor-pointer appearance-none rounded-[var(--radius-input)] border border-border bg-background pl-3 pr-8 text-xs font-medium text-foreground"
                    >
                      {Object.entries(languageNames).map(([code, label]) => (
                        <option key={code} value={code}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2.5 size-3.5 text-muted-foreground" aria-hidden="true" />
                  </span>
                </label>
                <noscript>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {Object.entries(languageNames).map(([code, label]) => (
                      <a
                        key={code}
                        href={`?lang=${encodeURIComponent(code)}`}
                        className="rounded border border-border px-2 py-1 text-[11px] text-foreground"
                      >
                        {label}
                      </a>
                    ))}
                  </div>
                </noscript>
              </div>

              <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3">
                {hasCommerce && (
                  <a
                    href={authHref}
                    onClick={() => closeMobileMenu(false)}
                    className="inline-flex min-h-11 min-w-[5.75rem] items-center justify-center gap-1.5 rounded-[var(--radius-button)] border border-border bg-card px-4 text-sm font-medium text-foreground hover:bg-accent"
                  >
                    {authState === 'signed_in' && <User className="size-3.5 text-muted-foreground" aria-hidden="true" />}
                    <span>{resolvedAuthLabel}</span>
                  </a>
                )}
                {primaryCta && (
                  <a
                    href={primaryCta.href}
                    onClick={() => closeMobileMenu(false)}
                    className="inline-flex min-h-11 items-center justify-center rounded-[var(--radius-button)] bg-primary px-4 text-sm font-medium text-primary-foreground shadow-[var(--button-primary-shadow)]"
                  >
                    {primaryCta.label}
                  </a>
                )}
              </div>
            </div>
          </details>
        </div>
      </div>
    </header>
  )
}

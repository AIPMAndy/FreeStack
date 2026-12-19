import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  Coins,
  CreditCard,
  FolderOpen,
  Globe,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  Loader2,
  LogOut,
  Moon,
  RefreshCw,
  Shield,
  Sun,
  Ticket,
  User,
  Users,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AccountWorkspaceContext,
  clearCheckoutSnapshots,
  clearPrivateAccountQueries,
  randomIdempotencyKey,
  type AccountAccess,
  type AccountBannerKey,
  type AccountBilling,
  type AccountContextValue,
  type AccountDashboard,
  type AccountLanguage,
  type AccountMember,
  type AccountProduct,
  type AccountState,
} from '../commerce/account-context.tsx'
import { announceChange, monitorSpace, onOtherTabChange, viewKey } from '../commerce/account-events.ts'
import { hasFiles, hasKeys } from '../commerce/account-slot.tsx'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { persistAuthLocale, resolveInitialAuthLocale } from '../commerce/auth/AuthShell.tsx'
import { commerceApi, type CommerceApiOptions, type CommerceStatusResponse } from '../commerce/auth/client.ts'
import { forgetCheckout, rememberCheckout, watchCheckout } from '../commerce/checkout-return.ts'
import { disableGoogleAutoSelect } from '../commerce/google-one-tap.tsx'
import { intervalLabel, locale, messages } from '../commerce/messages.ts'
import { destination, destinationWithLocale } from '../commerce/return.ts'
import { getSupportCopy } from '../commerce/support-copy.ts'
import type { Settings } from '../commerce/settings.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { AppShell, type AppShellNavGroup, type AppShellNavItem } from '../components/shell/AppShell'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { SidebarMeter } from '../components/ui/sidebar'
import { languageNames } from '../i18n'
import { usePublicSiteConfig } from '../kernel/public-config-context'
import { avatarInitials, avatarToneClass } from '../lib/avatar'
import { cn } from '../lib/cn'
import { officialDemo } from '../studio/site'
import { applyThemeMode, resolveEffectiveColorScheme } from '../theme'

export const Route = createFileRoute('/account')({ head: () => ({ meta: [{ name: 'robots', content: 'noindex, nofollow' }] }), component: AccountLayout })

const REDEEM_SKU_LABELS: Record<AccountLanguage, string> = {
  en: 'Redeem Code',
  zh: '兑换码',
  ja: '引き換えコード',
  ko: '리딤 코드',
  de: 'Einlösecode',
  fr: 'Code cadeau',
  es: 'Código de canje',
  pt: 'Código de resgate',
}

const LEGACY_HASH_ROUTES: Record<string, string> = {
  profile: '/account/profile',
  sessions: '/account/security',
  orders: '/account/billing',
  credits: '/account/credits',
  teams: '/account/team',
  files: '/account/files',
  keys: '/account/apikeys',
  redeem: '/account/redeem',
  support: '/account/support',
  tickets: '/account/support',
  access: '/account',
  'delete-account': '/account/security',
}

function urlAuthParam(): string {
  if (typeof window === 'undefined') return ''
  return new URLSearchParams(window.location.search).get('auth')?.trim() ?? ''
}

function readA7sVisitorId(): string | undefined {
  try {
    const w = globalThis as { a7s?: (cmd: string) => unknown }
    const id = typeof w.a7s === 'function' ? w.a7s('visitor') : undefined
    return typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) ? id : undefined
  } catch {
    return undefined
  }
}

interface StoredCheckoutAttempt {
  key: string
  order?: string
  language: string
  a7sVisitorId: string | null
}

function readCheckoutAttempt(bucket: string, fallbackLanguage: string): StoredCheckoutAttempt | null {
  try {
    const raw = window.sessionStorage.getItem(bucket)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as Partial<StoredCheckoutAttempt>
      if (parsed && typeof parsed.key === 'string' && typeof parsed.language === 'string') {
        const vid =
          typeof parsed.a7sVisitorId === 'string' && /^[a-f0-9]{32}$/.test(parsed.a7sVisitorId)
            ? parsed.a7sVisitorId
            : null
        return {
          key: parsed.key,
          order: typeof parsed.order === 'string' ? parsed.order : undefined,
          language: parsed.language,
          a7sVisitorId: vid,
        }
      }
    } catch {
      // Legacy key:order format.
    }
    const [priorKey, priorOrder] = raw.split(':')
    return priorKey
      ? {
          key: priorKey,
          order: priorOrder || undefined,
          language: fallbackLanguage,
          a7sVisitorId: readA7sVisitorId() ?? null,
        }
      : null
  } catch {
    return null
  }
}

function AccountLayout() {
  const navigate = useNavigate()
  const pathname = useRouterState({ select: state => state.location.pathname })
  const site = usePublicSiteConfig()

  const [language, setLanguageState] = useState<AccountLanguage>('en')
  const [service, setService] = useState<CommerceStatusResponse>()
  const [dashboard, setDashboard] = useState<AccountDashboard>()
  const [checking, setChecking] = useState(true)
  const [redirectingToAuth, setRedirectingToAuth] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string>()
  const [banner, setBanner] = useState<AccountBannerKey>()
  const [pendingInvite, setPendingInvite] = useState('')
  const [requestedSku, setRequestedSku] = useState('')
  const [supportOpenCount, setSupportOpenCount] = useState(0)
  const [retryPayment, setRetryPayment] = useState<() => void>()
  const [isDark, setIsDark] = useState(false)

  const queryClient = useQueryClient()
  const controllerRef = useRef<AbortController | null>(null)
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)

  useEffect(() => {
    const syncTheme = () => setIsDark(resolveEffectiveColorScheme() === 'dark')
    syncTheme()
    window.addEventListener('a7s:theme-changed', syncTheme)
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', syncTheme)
    return () => {
      window.removeEventListener('a7s:theme-changed', syncTheme)
      mq?.removeEventListener?.('change', syncTheme)
    }
  }, [])

  const setLanguage = useCallback((next: AccountLanguage) => {
    setLanguageState(next)
    persistAuthLocale(next)
  }, [])

  const watchPayment = useCallback(
    (snapshot: AccountDashboard, options: { signal: AbortSignal; scope: string; session?: string }) => {
      const { space } = snapshot
      const identity = viewKey(space)
      function patchDashboard(patch: Partial<AccountDashboard>) {
        setDashboard(prev =>
          prev && viewKey(prev.space) === identity && !options.signal.aborted ? { ...prev, ...patch } : prev,
        )
      }

      const retry = watchCheckout(
        space,
        snapshot.billing.orders,
        options.signal,
        async (id, signal, initialPaid) => {
          const req = { ...options, signal }
          const billing = initialPaid ? snapshot.billing : await commerceApi<AccountBilling>('billing', req)
          const order = billing.orders.find(item => item.id === id)
          if (!order || order.status === 'open') return false
          if (!initialPaid) patchDashboard({ billing })
          const access = await commerceApi<AccountAccess>('entitlements', req)
          patchDashboard({ access })
          if (order.kind === 'subscription') {
            if (space.settings) {
              const nextSpace = await commerceApi<AccountState>('account?settings=1', req)
              if (viewKey(nextSpace) !== identity) throw new Error('scope_changed')
              patchDashboard({ space: nextSpace })
            }
            if (order.status === 'paid' && !access.subscriptions.includes(id)) return false
          }
          return true
        },
        () => setRetryPayment(undefined),
        () => void refreshRef.current(copy.changed),
      )
      setRetryPayment(() => retry)
    },
    [copy.changed],
  )

  const refresh = useCallback(
    async (nextNotice?: string) => {
      controllerRef.current?.abort()
      setRetryPayment(undefined)
      const controller = new AbortController()
      controllerRef.current = controller
      const signal = controller.signal
      setBusy(false)
      setChecking(true)
      setNotice(nextNotice)

      try {
        const readiness: CommerceStatusResponse = officialDemo
          ? { status: 'protected_demo' }
          : await commerceApi<CommerceStatusResponse>('status?session=1', { signal })
        if (signal.aborted) return
        setService(readiness)
        if (readiness.status === 'setup' || readiness.status === 'protected_demo') {
          setDashboard(undefined)
          return
        }
        if (readiness.status === 'ready' && readiness.signedIn === false) {
          setDashboard(undefined)
          setRedirectingToAuth(true)
          const lang = resolveInitialAuthLocale()
          const target = destination(window.location.pathname + window.location.search + window.location.hash)
          const signInUrl = new URL('/sign-in', window.location.origin)
          signInUrl.searchParams.set('lang', lang)
          if (target !== '/account') signInUrl.searchParams.set('returnTo', target)
          const authParam = urlAuthParam()
          if (authParam) signInUrl.searchParams.set('auth', authParam)
          window.location.replace(signInUrl.pathname + signInUrl.search)
          return
        }

        const space = await commerceApi<AccountState>('account?settings=1', { signal })
        const reqOpts = { signal, scope: `${space.accountId}:${space.scopeVersion}`, session: space.session }
        const [access, billing, memberRows] = await Promise.all([
          commerceApi<AccountAccess>('dashboard', reqOpts),
          commerceApi<AccountBilling>('billing', reqOpts),
          space.kind === 'team' && space.role === 'owner'
            ? commerceApi<AccountMember[]>('members', reqOpts)
            : Promise.resolve([]),
        ])
        if (signal.aborted) return
        const snapshot: AccountDashboard = { space, access, billing, memberRows }
        setDashboard(snapshot)
        if (readiness.status === 'ready') watchPayment(snapshot, reqOpts)
        void commerceApi<{ items?: { status?: string }[] }>('tickets', reqOpts)
          .then(result => {
            if (!signal.aborted) {
              setSupportOpenCount((result.items ?? []).filter(item => item.status === 'open').length)
            }
          })
          .catch(() => {})
      } catch (err) {
        if (signal.aborted) return
        const code = err instanceof Error ? err.message : ''
        if (code === 'sign_in_required') {
          setDashboard(undefined)
          setRedirectingToAuth(true)
          const lang = resolveInitialAuthLocale()
          const target = destination(window.location.pathname + window.location.search + window.location.hash)
          const signInUrl = new URL('/sign-in', window.location.origin)
          signInUrl.searchParams.set('lang', lang)
          if (target !== '/account') signInUrl.searchParams.set('returnTo', target)
          const authParam = urlAuthParam()
          if (authParam) signInUrl.searchParams.set('auth', authParam)
          window.location.replace(signInUrl.pathname + signInUrl.search)
          return
        }
        if (code === 'scope_changed') forgetCheckout()
        setNotice(resolveAuthErrorMessage(resolveInitialAuthLocale(), err))
      } finally {
        if (!signal.aborted) setChecking(false)
      }
    },
    [watchPayment],
  )

  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  const clearPrivateForTransition = useCallback(async () => {
    controllerRef.current?.abort()
    controllerRef.current = new AbortController()
    setRetryPayment(undefined)
    setDashboard(undefined)
    await clearPrivateAccountQueries(queryClient)
  }, [queryClient])

  // Handle legacy hash/query redirects and bootstrap on mount
  useEffect(() => {
    const initialLang = resolveInitialAuthLocale()
    setLanguageState(initialLang)
    document.documentElement.lang = initialLang

    const url = new URL(window.location.href)
    const hashParams = new URLSearchParams(url.hash.slice(1))
    const rawHash = url.hash.slice(1)
    const loginToken = hashParams.get('login')
    const resetToken = hashParams.get('reset')
    const verifyToken = hashParams.get('verify-email')
    const inviteToken = hashParams.get('invite')
    const ticketHash = hashParams.get('ticket')
    const authResult = url.searchParams.get('auth')
    const skuParam = url.searchParams.get('sku')?.trim() ?? ''

    if (ticketHash && (url.pathname === '/account' || url.pathname === '/account/')) {
      window.location.replace(
        `/account/support?ticket=${encodeURIComponent(ticketHash)}&lang=${initialLang}`,
      )
      return
    }

    if (loginToken) {
      const returnParam = url.searchParams.get('returnTo')
      const suffix = returnParam ? `&returnTo=${encodeURIComponent(destination(returnParam))}` : ''
      window.location.replace(`/sign-in?lang=${initialLang}${suffix}#login=${encodeURIComponent(loginToken)}`)
      return
    }
    if (resetToken) {
      window.location.replace(`/reset-password?lang=${initialLang}#reset=${encodeURIComponent(resetToken)}`)
      return
    }
    if (verifyToken) {
      window.location.replace(`/verify-email?lang=${initialLang}#verify-email=${encodeURIComponent(verifyToken)}`)
      return
    }

    if (skuParam) {
      setRequestedSku(skuParam)
      if (url.pathname === '/account' || url.pathname === '/account/') {
        window.location.replace('/account/billing' + url.search)
        return
      }
    }

    if (inviteToken) {
      setPendingInvite(inviteToken)
      if (url.pathname === '/account' || url.pathname === '/account/') {
        window.location.replace('/account/team' + url.search + '#invite=' + encodeURIComponent(inviteToken))
        return
      }
    } else if (rawHash && LEGACY_HASH_ROUTES[rawHash]) {
      const targetSubpath = LEGACY_HASH_ROUTES[rawHash]
      url.hash = ''
      window.history.replaceState(window.history.state, '', url.pathname + url.search)
      void navigate({ to: targetSubpath as never, search: { lang: initialLang } as never, replace: true })
    }

    if (authResult) {
      url.searchParams.delete('auth')
      window.history.replaceState(window.history.state, '', url.pathname + url.search)
      if (authResult === 'link_mismatch') setBanner('linkMismatch')
      else if (authResult === 'link_conflict') setBanner('linkConflict')
      else if (authResult === 'email_unverified') setBanner('linkEmailUnverified')
      else if (authResult === 'linked') setBanner('linkSuccess')
      if ((authResult === 'complete' || authResult === 'linked') && !officialDemo) {
        announceChange()
        const rawReturnTo = url.searchParams.get('returnTo')
        if (rawReturnTo) {
          const dest = destinationWithLocale(rawReturnTo, initialLang)
          const current = window.location.pathname + window.location.search + window.location.hash
          if (dest !== current) {
            window.location.replace(dest)
            return
          }
        }
      }
    }

    void refreshRef.current(authResult === 'failed' ? messages[initialLang].invalid : undefined)

    const unsubTabs = onOtherTabChange(() => {
      void (async () => {
        await clearPrivateForTransition()
        await refreshRef.current()
      })()
    })
    const onStorage = (event: StorageEvent) => {
      if (event.key && /session|auth|token|account/i.test(event.key)) {
        void clearPrivateForTransition()
      }
    }
    window.addEventListener('storage', onStorage)
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void refreshRef.current()
    }
    window.addEventListener('pageshow', onPageShow)

    return () => {
      unsubTabs()
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pageshow', onPageShow)
      controllerRef.current?.abort()
    }
  }, [navigate, clearPrivateForTransition])

  const identity = dashboard ? viewKey(dashboard.space) : undefined
  const previousIdentityRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (identity && previousIdentityRef.current && previousIdentityRef.current !== identity) {
      void clearPrivateAccountQueries(queryClient)
    }
    if (identity) previousIdentityRef.current = identity
    if (!identity) return
    return monitorSpace(identity, () => {
      void (async () => {
        await clearPrivateForTransition()
        await refreshRef.current()
      })()
    })
  }, [identity, queryClient, clearPrivateForTransition])

  useEffect(() => {
    if (retryPayment || !dashboard) return
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshRef.current()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [retryPayment, dashboard])

  const scope = dashboard ? `${dashboard.space.accountId}:${dashboard.space.scopeVersion}` : ''
  const sessionToken = dashboard?.space.session

  const request = useCallback(
    async <T,>(path: string, config: CommerceApiOptions = {}): Promise<T> => {
      const signal = config.signal ?? controllerRef.current?.signal
      return commerceApi<T>(path, {
        signal,
        scope: config.scope ?? scope,
        session: config.session ?? sessionToken,
        ...config,
      })
    },
    [scope, sessionToken],
  )

  const notifyChanged = useCallback(async () => {
    forgetCheckout()
    announceChange()
    await refreshRef.current()
  }, [])

  const switchSpace = useCallback(
    async (accountId: string) => {
      if (busy || !dashboard) return
      setBusy(true)
      try {
        await request('switch', { form: { accountId } })
        forgetCheckout()
        clearCheckoutSnapshots()
        await clearPrivateForTransition()
        announceChange()
        await refreshRef.current()
      } catch (err) {
        setNotice(resolveAuthErrorMessage(language, err))
      } finally {
        setBusy(false)
      }
    },
    [busy, dashboard, request, language, clearPrivateForTransition],
  )

  const logout = useCallback(async () => {
    if (busy) return
    setBusy(true)
    try {
      forgetCheckout()
      clearCheckoutSnapshots()
      await request('logout', { form: {} })
      await clearPrivateForTransition()
      disableGoogleAutoSelect()
      announceChange()
      window.location.replace(`/sign-in?lang=${language}`)
    } catch (err) {
      setNotice(resolveAuthErrorMessage(language, err))
      setBusy(false)
    }
  }, [busy, request, language, clearPrivateForTransition])

  const startCheckout = useCallback(
    async (sku: string) => {
      if (!dashboard) return
      const { space, billing } = dashboard
      const bucket = `starter-checkout:${space.accountId}/${sku}`
      const prior = readCheckoutAttempt(bucket, language)
      const completed = Boolean(
        prior?.order &&
          billing.orders.some(order => order.id === prior.order && ['paid', 'refunded'].includes(order.status)),
      )
      const attempt: StoredCheckoutAttempt =
        !completed && prior
          ? prior
          : { key: randomIdempotencyKey(), language, a7sVisitorId: readA7sVisitorId() ?? null }
      try {
        window.sessionStorage.setItem(bucket, JSON.stringify(attempt))
      } catch {
        // Optional storage.
      }
      try {
        const form = attempt.a7sVisitorId
          ? { sku, key: attempt.key, language: attempt.language, a7sVisitorId: attempt.a7sVisitorId }
          : { sku, key: attempt.key, language: attempt.language }
        const result = await request<{ order: string; url: string }>('checkout', { form })
        try {
          window.sessionStorage.setItem(bucket, JSON.stringify({ ...attempt, order: result.order }))
        } catch {
          // Optional storage.
        }
        rememberCheckout(space, result.order)
        window.location.assign(result.url)
      } catch (err) {
        if (err instanceof Error && ['checkout_expired', 'idempotency_conflict'].includes(err.message)) {
          try {
            window.sessionStorage.removeItem(bucket)
          } catch {
            // Optional storage.
          }
        }
        throw err
      }
    },
    [dashboard, language, request],
  )

  const openPortal = useCallback(
    async (orderId: string) => {
      const result = await request<{ url: string }>('portal', { form: { orderId, language } })
      window.location.assign(result.url)
    },
    [request, language],
  )

  const backfillReceipts = useCallback(
    async (orderId?: string) => {
      await request('charges/receipts', { form: orderId ? { orderId } : {} })
    },
    [request],
  )

  const updateSettingsLocal = useCallback((updater: (prev: Settings) => Settings) => {
    setDashboard(prev => {
      if (!prev?.space.settings) return prev
      return {
        ...prev,
        space: {
          ...prev.space,
          settings: updater(prev.space.settings),
        },
      }
    })
  }, [])

  const numberFormatter = useMemo(() => new Intl.NumberFormat(language), [language])

  const navigateTo = useCallback(
    (subpath: string) => {
      void navigate({ to: subpath as never, search: { lang: language } as never })
    },
    [navigate, language],
  )

  const productName = useCallback(
    (sku: string) => {
      const matched = dashboard?.billing.products.find(item => item.sku === sku)
      const localized = matched?.display?.[language]?.name ?? matched?.display?.en?.name
      if (localized) return localized
      if (sku === 'pro-monthly') return copy.proName
      if (sku === 'credits-100') return copy.packName
      if (sku === 'watermark-removal') return copy.featureName
      if (sku === 'signup-bonus' || sku === 'welcome-bonus') return words.welcomeBonusBadge
      if (sku.startsWith('redeem:')) {
        const tag = sku.slice('redeem:'.length).trim()
        const prefix = REDEEM_SKU_LABELS[language] ?? REDEEM_SKU_LABELS.en
        return tag ? `${prefix} · ${tag}` : prefix
      }
      return sku.replace(/[-_]+/g, ' ')
    },
    [dashboard?.billing.products, copy, language, words.welcomeBonusBadge],
  )

  const displayProduct = useCallback(
    (product: AccountProduct) => {
      const display = product.display?.[language] ?? product.display?.en
      const example =
        product.sku === 'credits-100' && product.units !== 100 ? copy.pack : productName(product.sku)
      const cadence =
        product.kind === 'pack'
          ? copy.pack
          : product.kind === 'feature'
            ? copy.oneTime
            : intervalLabel(language, product.interval ?? (product.sku === 'pro-monthly' ? 'monthly' : undefined))
      const detail =
        display?.description ??
        (product.units
          ? (product.kind === 'pack' ? copy.oneTimeCredits : copy.cycleCredits).replace(
              '{units}',
              numberFormatter.format(product.units),
            )
          : product.sku === 'watermark-removal'
            ? copy.featureDetail
            : undefined)
      return { name: display?.name ?? example, cadence, detail }
    },
    [language, copy, productName, numberFormatter],
  )

  const navGroups = useMemo<AppShellNavGroup[]>(() => {
    if (!dashboard || !service) return []
    const { space } = dashboard
    const generalItems: AppShellNavItem[] = [
      { id: 'overview', label: ui.navOverview, href: '/account', icon: LayoutDashboard },
      { id: 'profile', label: ui.navProfile, href: '/account/profile', icon: User },
      {
        id: 'security',
        label: ui.navSecurity,
        href: '/account/security',
        icon: Shield,
        badge: space.settings && space.settings.method === 'email' && !space.settings.emailVerified ? '!' : undefined,
        badgeVariant: 'warning',
      },
    ]

    const billingItems: AppShellNavItem[] = [
      { id: 'billing', label: ui.navBilling, href: '/account/billing', icon: CreditCard },
      {
        id: 'credits',
        label: ui.navCredits,
        href: '/account/credits',
        icon: Coins,
      },
    ]
    if (service.canRedeem || space.canRedeem) {
      billingItems.push({ id: 'redeem', label: ui.navRedeem, href: '/account/redeem', icon: Ticket })
    }

    const workspaceItems: AppShellNavItem[] = []
    if (space.teams) {
      workspaceItems.push({ id: 'team', label: ui.navTeam, href: '/account/team', icon: Users })
    }
    if (hasFiles && space.files) {
      workspaceItems.push({ id: 'files', label: ui.navFiles, href: '/account/files', icon: FolderOpen })
    }
    if (hasKeys && space.agent) {
      workspaceItems.push({ id: 'apikeys', label: ui.navApiKeys, href: '/account/apikeys', icon: KeyRound })
    }

    generalItems.push({
      id: 'support',
      label: getSupportCopy(language).navTitle,
      href: '/account/support',
      icon: LifeBuoy,
      badge: supportOpenCount > 0 ? numberFormatter.format(supportOpenCount) : undefined,
      badgeVariant: 'secondary',
      badgeStyle: 'quiet',
    })

    return [
      { id: 'general', label: ui.navGroupGeneral, items: generalItems },
      { id: 'billing', label: ui.navGroupBilling, items: billingItems },
      ...(workspaceItems.length > 0
        ? [{ id: 'workspace', label: ui.navGroupWorkspace, items: workspaceItems }]
        : []),
    ]
  }, [dashboard, service, ui, numberFormatter, language, supportOpenCount])

  function toggleTheme() {
    const nextDark = !isDark
    setIsDark(nextDark)
    applyThemeMode(nextDark ? 'dark' : 'light')
  }

  if ((!dashboard && checking) || redirectingToAuth) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background text-muted-foreground">
        <div className="flex items-center gap-2.5 text-sm" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          <span>{copy.checking}</span>
        </div>
      </div>
    )
  }

  if (!service || service.status === 'protected_demo' || service.status === 'setup') {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="font-display text-2xl font-[var(--heading-weight)] text-foreground">{copy.title}</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {service?.status === 'setup' ? copy.setupLocal : copy.unavailable}
        </p>
        <div className="flex items-center gap-2.5 pt-2">
          {service?.status === 'setup' && (
            <Button type="button" onClick={() => window.location.assign(`/account/setup?lang=${language}`)}>
              {copy.setup}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={() => window.location.assign(`/?lang=${language}`)}>
            {copy.back}
          </Button>
        </div>
      </main>
    )
  }

  if (!dashboard) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-sm text-destructive-ink" role="alert">
          {notice || copy.error}
        </p>
        <Button type="button" onClick={() => void refresh()}>
          {words.retry}
        </Button>
      </main>
    )
  }

  const brandName = officialDemo ? 'FreeStack' : site.brandName
  const { space, access } = dashboard
  const settings = space.settings
  const displayName = settings?.profile.name?.trim() || copy[space.kind]
  const avatarInitial = avatarInitials(displayName, space.accountId)
  const avatarTone = avatarToneClass(space.accountId)
  const readOnlyViewAs = space.readOnlyViewAs === true
  const showUnverifiedBanner = Boolean(settings && settings.method === 'email' && !settings.emailVerified)

  const contextValue: AccountContextValue = {
    language,
    setLanguage,
    service,
    dashboard,
    scope,
    local: service.status === 'local',
    busy,
    readOnlyViewAs,
    banner,
    clearBanner: () => setBanner(undefined),
    retryPayment,
    pendingInvite,
    clearPendingInvite: () => setPendingInvite(''),
    requestedSku,
    supportOpenCount,
    setSupportOpenCount: (count: number) => setSupportOpenCount(count),
    signal: controllerRef.current?.signal ?? new AbortController().signal,
    request,
    refresh,
    notifyChanged,
    switchSpace,
    logout,
    startCheckout,
    openPortal,
    backfillReceipts,
    updateSettingsLocal,
    navigateTo,
    productName,
    displayProduct,
  }

  return (
    <AccountWorkspaceContext.Provider value={contextValue}>
      <AppShell
        activePath={pathname}
        groups={navGroups}
        mobileTitle={ui.mobileNavTitle}
        onNavigate={href => void navigate({ to: href as never, search: { lang: language } as never })}
        brand={
          <a href={`/?lang=${language}`} className="flex min-w-0 items-center gap-2.5">
            {!officialDemo && site.brandLogoUrl ? (
              <img src={site.brandLogoUrl} alt="" className="h-6 w-auto max-w-28 object-contain" />
            ) : (
              <span
                aria-hidden="true"
                className="flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-primary text-primary-foreground shadow-2xs"
              >
                <span className="text-xs font-semibold">
                  {Array.from(brandName.trim())[0]?.toUpperCase() || 'A'}
                </span>
              </span>
            )}
            <div className="min-w-0">
              <span className="block truncate font-display text-sm font-[var(--heading-weight)] tracking-tight text-foreground">
                {brandName}
              </span>
              <span className="block truncate text-[11px] text-muted-foreground">{copy.title}</span>
            </div>
          </a>
        }
        topbarLeft={
          <div className="flex min-w-0 items-center gap-2">
            {space.accounts.length > 1 ? (
              <label className="relative inline-flex h-8 items-center rounded-[var(--radius-button)] border border-border bg-card px-2.5 text-xs">
                <span className="sr-only">{ui.workspaceSwitchLabel}</span>
                <select
                  aria-label={ui.workspaceSwitchLabel}
                  disabled={busy}
                  value={space.accountId}
                  onChange={event => void switchSpace(event.target.value)}
                  className="max-w-44 cursor-pointer appearance-none bg-transparent pr-5 font-medium text-foreground outline-none"
                >
                  {space.accounts.map(acct => (
                    <option key={acct.id} value={acct.id} className="bg-popover text-popover-foreground">
                      {copy[acct.kind]}
                      {acct.kind === 'team' ? ` ${acct.id.slice(0, 8)}` : ''} · {words[acct.role]}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2 size-3.5 text-muted-foreground" aria-hidden="true" />
              </label>
            ) : (
              <Badge variant="secondary" className="text-[11px]">
                {copy[space.kind]} · {words[space.role]}
              </Badge>
            )}
          </div>
        }
        topbarRight={
          <>
            <a
              href={`/studio?lang=${language}`}
              className="hidden h-8 items-center gap-1.5 rounded-[var(--radius-button)] border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:inline-flex"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              <span>{ui.backToWorkspace}</span>
            </a>

            <label className="relative inline-flex h-8 items-center rounded-[var(--radius-button)] border border-border bg-card px-2 text-xs text-muted-foreground">
              <Globe className="mr-1 size-3.5 shrink-0" aria-hidden="true" />
              <span className="sr-only">{copy.language}</span>
              <select
                aria-label={copy.language}
                value={language}
                onChange={event => setLanguage(locale(event.target.value))}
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

            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Toggle theme"
              onClick={toggleTheme}
            >
              {isDark ? <Sun className="size-4" aria-hidden="true" /> : <Moon className="size-4" aria-hidden="true" />}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy || readOnlyViewAs}
              title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
              onClick={() => void logout()}
              className="gap-1.5 text-xs"
            >
              <LogOut className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{copy.signOut}</span>
            </Button>
          </>
        }
        sidebarBottomCard={
          <SidebarMeter
            label={copy.credits}
            value={numberFormatter.format(access.units)}
            progress={access.units <= 0 ? 0 : Math.min(100, Math.round((access.units / Math.max(access.units, 100)) * 100))}
            warning={access.units <= 10}
            action={
              <button
                type="button"
                aria-label={ui.navBilling}
                title={ui.navBilling}
                onClick={() => void navigate({ to: '/account/billing' as never, search: { lang: language } as never })}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--radius-button)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </button>
            }
          />
        }
        sidebarFooter={
          <div className="flex items-center justify-between gap-2.5 rounded-[var(--radius-card)] bg-muted/45 px-2.5 py-2 ring-1 ring-foreground/6">
            <div className="flex min-w-0 items-center gap-2.5">
              {settings?.avatarUrl ? (
                <img
                  src={settings.avatarUrl}
                  alt={displayName}
                  className="size-8 shrink-0 rounded-full object-cover ring-1 ring-border"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ring-1 ring-inset',
                    avatarTone,
                  )}
                >
                  {avatarInitial}
                </span>
              )}
              <div className="min-w-0 leading-tight">
                <div className="truncate text-xs font-medium text-foreground">{displayName}</div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {copy[space.kind]} · {words[space.role]}
                </div>
              </div>
            </div>
          </div>
        }
        contentClassName="max-w-5xl pb-20 sm:pb-6"
      >
        {service.status === 'local' && (
          <div className="rounded-[var(--radius-card)] border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
            <strong className="font-medium text-foreground">{copy.local}</strong> · {copy.localPayments}
          </div>
        )}

        {showUnverifiedBanner && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-warning/40 bg-warning/10 px-4 py-3 text-xs text-foreground"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="size-4 shrink-0 text-warning-ink" aria-hidden="true" />
              <span>{words.emailUnverifiedBanner}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => window.location.assign(`/verify-email?lang=${language}`)}
            >
              {ui.verifyNow}
            </Button>
          </div>
        )}

        {retryPayment && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-primary/30 bg-primary/8 px-4 py-3 text-xs text-foreground"
          >
            <div className="flex items-center gap-2">
              <RefreshCw className="size-4 animate-spin text-primary-ink" aria-hidden="true" />
              <span>{copy.pending}</span>
            </div>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={retryPayment}>
              {words.retry}
            </Button>
          </div>
        )}

        {banner && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-[var(--radius-card)] border border-border bg-card px-4 py-3 text-xs text-foreground"
          >
            <span>{words[banner]}</span>
            <button
              type="button"
              onClick={() => setBanner(undefined)}
              aria-label={language === 'zh' ? '关闭提示' : 'Dismiss'}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-button)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground max-sm:size-11"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {notice && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive-ink"
          >
            <span className="flex-1">{notice}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void refresh()}>
              {words.retry}
            </Button>
            <button
              type="button"
              onClick={() => setNotice(undefined)}
              aria-label={language === 'zh' ? '关闭提示' : 'Dismiss'}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-button)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground max-sm:size-11"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <Outlet />
      </AppShell>
    </AccountWorkspaceContext.Provider>
  )
}

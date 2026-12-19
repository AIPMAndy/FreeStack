import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import {
  Activity,
  ArrowUpCircle,
  BarChart3,
  Bot,
  ChevronRight,
  Coins,
  CreditCard,
  ExternalLink,
  FileText,
  FolderTree,
  Globe,
  Home,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  Mail,
  Moon,
  Palette,
  Repeat,
  Settings,
  Shield,
  ShieldAlert,
  Sparkles,
  Sun,
  Ticket,
  Users,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import {
  ADMIN_SESSION_LOST_EVENT,
  adminFetch,
  clearPrivateAdminQueries,
  fetchAdminSession,
  hasAdminCapability,
  navigateInternalHref,
  type AdminSessionData,
} from '../../admin/ui/api'
import { AdminSessionContext } from '../../admin/ui/context'
import { AdminLocaleProvider, useAdminLocale, type AdminMessageKey } from '../../admin/ui/i18n'
import { translateRoleCode } from '../../admin/ui/labels'
import { CommandMenu, type CommandItem } from '../../components/patterns/CommandMenu'
import { avatarInitials, avatarToneClass } from '../../lib/avatar'
import { AppShell, type AppShellNavGroup, type AppShellNavItem } from '../../components/shell/AppShell'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { SidebarSearchTrigger } from '../../components/ui/sidebar'
import { Skeleton } from '../../components/ui/skeleton'
import { installed } from '../../features'
import { normalizeAdminNavGroup, type AdminNavGroup } from '../../kernel/contracts'
import { collectClientAdminNavItems } from '../../kernel/client-module-registry'
import { cn } from '../../lib/cn'
import { applyThemeMode, resolveEffectiveColorScheme } from '../../theme'

export const Route = createFileRoute('/admin')({
  head: () => ({ meta: [{ name: 'robots', content: 'noindex, nofollow' }] }),
  component: AdminLayoutWrapper,
})

interface StaticNavDef {
  readonly id: string
  readonly group: AdminNavGroup
  readonly labelKey: AdminMessageKey
  readonly keywords: readonly string[]
  readonly href: string
  readonly icon: ComponentType<{ className?: string }>
  readonly capability: string
  readonly anyCapability?: readonly string[]
  readonly requireModule?: string
  readonly requirePersist?: boolean
  readonly humanOnly?: boolean
  readonly badgeKey?: 'pendingReviews' | 'openTickets' | 'failedMediaJobs' | 'pendingApprovals'
}

const BUILTIN_NAV_ITEMS: readonly StaticNavDef[] = [
  { id: 'overview', group: 'insights', labelKey: 'nav.overview', keywords: ['dashboard', 'kpi', 'funnel', '总览', '漏斗'], href: '/admin', icon: LayoutDashboard, capability: 'admin.analytics.read' },
  { id: 'analytics', group: 'insights', labelKey: 'nav.analytics', keywords: ['a7s', 'traffic', 'ai', 'visitors', '行为', '流量'], href: '/admin/analytics', icon: BarChart3, capability: 'admin.analytics.read' },
  { id: 'users', group: 'users', labelKey: 'nav.users', keywords: ['accounts', 'customers', '360', '用户', '账号'], href: '/admin/users', icon: Users, capability: 'admin.users.read', requireModule: 'commerce' },
  { id: 'roles', group: 'users', labelKey: 'nav.roles', keywords: ['rbac', 'access', 'matrix', '角色', '权限矩阵'], href: '/admin/roles', icon: Shield, capability: 'admin.rbac.read' },
  { id: 'permissions', group: 'users', labelKey: 'nav.permissions', keywords: ['rbac', 'capability', '权限码'], href: '/admin/permissions', icon: KeyRound, capability: 'admin.rbac.read' },
  { id: 'orders', group: 'billing', labelKey: 'nav.orders', keywords: ['payments', 'refund', 'waffo', 'dodo', 'stripe', '订单', '退款'], href: '/admin/orders', icon: CreditCard, capability: 'admin.orders.read', requireModule: 'commerce' },
  { id: 'subscriptions', group: 'billing', labelKey: 'nav.subscriptions', keywords: ['recurring', 'plan', '订阅', '套餐'], href: '/admin/subscriptions', icon: Repeat, capability: 'admin.subscriptions.read', requireModule: 'commerce' },
  { id: 'credits', group: 'billing', labelKey: 'nav.credits', keywords: ['ledger', 'balance', '积分', '流水'], href: '/admin/credits', icon: Coins, capability: 'admin.credits.read', requireModule: 'commerce' },
  { id: 'redeem', group: 'billing', labelKey: 'nav.redeem', keywords: ['promo', 'voucher', 'gift', 'code', '兑换码', '礼品卡'], href: '/admin/redeem', icon: Ticket, capability: 'admin.redeem.read', requireModule: 'commerce' },
  { id: 'reviews', group: 'billing', labelKey: 'nav.reviews', keywords: ['cas', 'dispute', 'conflict', '复核', '异常'], href: '/admin/reviews', icon: ShieldAlert, capability: 'admin.reviews.read', requireModule: 'commerce', badgeKey: 'pendingReviews' },
  { id: 'posts', group: 'content', labelKey: 'nav.posts', keywords: ['blog', 'markdown', 'cms', '博客', '文章'], href: '/admin/posts', icon: FileText, capability: 'admin.blog.read', requireModule: 'marketing' },
  { id: 'categories', group: 'content', labelKey: 'nav.categories', keywords: ['taxonomy', 'blog', '分类'], href: '/admin/categories', icon: FolderTree, capability: 'admin.blog.read', requireModule: 'marketing' },
  { id: 'waitlist', group: 'content', labelKey: 'nav.waitlist', keywords: ['leads', 'csv', '候补', '线索'], href: '/admin/waitlist', icon: Mail, capability: 'admin.waitlist.read', requireModule: 'marketing' },
  { id: 'tickets', group: 'content', labelKey: 'nav.tickets', keywords: ['support', 'help', 'inbox', '工单', '客服'], href: '/admin/tickets', icon: LifeBuoy, capability: 'admin.tickets.read', requireModule: 'commerce', badgeKey: 'openTickets' },
  { id: 'media-jobs', group: 'content', labelKey: 'nav.media-jobs', keywords: ['ai', 'render', 'queue', 'video', '任务', '媒体'], href: '/admin/media-jobs', icon: Sparkles, capability: 'admin.media.read', requireModule: 'media', badgeKey: 'failedMediaJobs' },
  {
    id: 'agents',
    group: 'system',
    labelKey: 'nav.agents',
    keywords: ['mcp', 'approvals', 'keys', 'agent', '审批'],
    href: '/admin/agents',
    icon: Bot,
    capability: 'admin.agents.manage',
    anyCapability: ['admin.agents.manage', 'admin.approvals.decide'],
    requireModule: 'commerce',
    requirePersist: true,
    humanOnly: true,
    badgeKey: 'pendingApprovals',
  },
  { id: 'audit', group: 'system', labelKey: 'nav.audit', keywords: ['logs', 'history', 'immutable', '审计'], href: '/admin/audit', icon: ListChecks, capability: 'admin.audit.read', requireModule: 'commerce' },
  { id: 'settings', group: 'system', labelKey: 'nav.settings', keywords: ['config', 'theme', 'design', '设置', '配置', '主题'], href: '/admin/settings', icon: Settings, capability: 'admin.settings.read' },
  { id: 'updates', group: 'system', labelKey: 'nav.updates', keywords: ['release', 'upgrade', 'version', '更新', '版本'], href: '/admin/updates', icon: ArrowUpCircle, capability: 'admin.system.read' },
]

const GROUP_META: ReadonlyArray<{
  id: AdminNavGroup
  labelKey: AdminMessageKey
  collapsible?: boolean
  defaultOpen?: boolean
}> = [
  { id: 'insights', labelKey: 'group.insights' },
  { id: 'users', labelKey: 'group.users', collapsible: true, defaultOpen: false },
  { id: 'billing', labelKey: 'group.billing' },
  { id: 'content', labelKey: 'group.content', collapsible: true, defaultOpen: false },
  { id: 'system', labelKey: 'group.system' },
]

const SETTINGS_QUICK_JUMPS: ReadonlyArray<{
  readonly id: string
  readonly en: string
  readonly zh: string
  readonly keywords: readonly string[]
}> = [
  { id: 'general', en: 'Settings · General & Brand', zh: '设置 · 常规与品牌', keywords: ['brand', 'logo', 'locale', '品牌', '标题'] },
  { id: 'appearance', en: 'Settings · Appearance & DESIGN.md', zh: '设置 · 外观与主题画廊', keywords: ['theme', 'design', 'preset', 'vercel', 'apple', 'claude', '主题', '外观', '皮肤'] },
  { id: 'analytics', en: 'Settings · A7s Analytics', zh: '设置 · A7s 行为分析', keywords: ['a7s', 'ga4', 'tracking', '统计', '分析'] },
  { id: 'auth', en: 'Settings · Authentication & Access', zh: '设置 · 认证与登录', keywords: ['google', 'oauth', 'password', 'turnstile', '登录', '认证'] },
  { id: 'payments', en: 'Settings · Payments & Catalog', zh: '设置 · 支付与商品目录', keywords: ['waffo', 'dodo', 'stripe', 'catalog', 'redeem', '支付', '收款'] },
  { id: 'mail', en: 'Settings · Transactional Email', zh: '设置 · 事务邮件与预览', keywords: ['email', 'resend', 'smtp', 'cloudflare', '邮件'] },
  { id: 'storage_ai', en: 'Settings · Storage (R2) & AI', zh: '设置 · R2 存储与 AI 模型', keywords: ['r2', 'bf16', 'evolink', 'openrouter', 'ai', '存储', '模型'] },
  { id: 'support_widget', en: 'Settings · Support & Chat Widget', zh: '设置 · 客服与浮窗', keywords: ['crisp', 'tawk', 'chat', 'ticket', '客服', '浮窗'] },
  { id: 'ops_notify', en: 'Settings · Team & Webhook Alerts', zh: '设置 · 运营通知机器人', keywords: ['telegram', 'feishu', 'wecom', 'webhook', '飞书', '企微', '通知'] },
  { id: 'custom_kv', en: 'Settings · Feature Flags & Custom Config', zh: '设置 · 自定义 KV 与绑定', keywords: ['kv', 'flags', 'bindings', '自定义'] },
]

function buildNavGroups(
  session: AdminSessionData | undefined,
  t: (key: AdminMessageKey) => string,
): AppShellNavGroup[] {
  const installedSet = new Set(session?.installedModules ?? [])
  const hasModule = (mod?: string) => !mod || installedSet.has(mod) || installed(mod)
  const pluginItems = collectClientAdminNavItems()

  return GROUP_META.map(groupMeta => {
    const items: AppShellNavItem[] = []
    for (const def of BUILTIN_NAV_ITEMS) {
      if (def.group !== groupMeta.id) continue
      if (!hasModule(def.requireModule)) continue
      if (def.requirePersist && (!session?.canPersist || session?.humanControlPlaneEnabled === false)) continue
      if (def.humanOnly && session?.principal.kind === 'admin_agent') continue
      const allowed = def.anyCapability
        ? def.anyCapability.some(cap => hasAdminCapability(session, cap))
        : hasAdminCapability(session, def.capability)
      if (!allowed) continue
      const badgeVal = def.badgeKey ? session?.badges[def.badgeKey] : undefined
      items.push({
        id: def.id,
        label: t(def.labelKey),
        href: def.href,
        icon: def.icon,
        badge: badgeVal && badgeVal > 0 ? badgeVal : undefined,
        badgeStyle: def.badgeKey ? 'pill' : undefined,
        badgeVariant:
          def.badgeKey === 'pendingReviews' ||
          def.badgeKey === 'failedMediaJobs' ||
          def.badgeKey === 'pendingApprovals'
            ? 'destructive'
            : def.badgeKey === 'openTickets'
              ? 'warning'
              : 'secondary',
      })
    }
    for (const ext of pluginItems) {
      if (normalizeAdminNavGroup(ext.group) !== groupMeta.id) continue
      if (ext.permission && !hasAdminCapability(session, ext.permission)) continue
      if (items.some(i => i.href === ext.to)) continue
      items.push({
        id: `plugin-${ext.id}`,
        label: ext.label,
        href: ext.to,
        icon: Activity,
      })
    }
    return {
      id: groupMeta.id,
      label: t(groupMeta.labelKey),
      items,
      collapsible: groupMeta.collapsible,
      defaultOpen: groupMeta.defaultOpen,
    }
  }).filter(group => group.items.length > 0)
}

function resolveBreadcrumbs(
  pathname: string,
  navGroups: readonly AppShellNavGroup[],
  t: (key: AdminMessageKey) => string,
): Array<{ label: string; href?: string }> {
  const clean = pathname.replace(/\/+$/, '') || '/admin'
  if (clean.startsWith('/admin/users/') && clean.length > '/admin/users/'.length) {
    const userId = decodeURIComponent(clean.slice('/admin/users/'.length))
    return [
      { label: t('group.users') },
      { label: t('nav.users'), href: '/admin/users' },
      { label: userId.length > 18 ? `${userId.slice(0, 12)}…` : userId },
    ]
  }
  for (const group of navGroups) {
    for (const item of group.items) {
      if (item.href === clean) {
        return [{ label: group.label }, { label: item.label }]
      }
    }
  }
  return [{ label: t('adminConsole') }]
}

function AdminLayoutWrapper() {
  const sessionQuery = useQuery({
    queryKey: ['admin-session'],
    queryFn: fetchAdminSession,
    staleTime: 60_000,
    retry: false,
  })

  return (
    <AdminLocaleProvider defaultLocale={sessionQuery.data?.site?.defaultLocale}>
      <AdminLayoutInner sessionQuery={sessionQuery} />
    </AdminLocaleProvider>
  )
}

function AdminLayoutInner({
  sessionQuery,
}: {
  sessionQuery: ReturnType<typeof useQuery<AdminSessionData>>
}) {
  const navigate = useNavigate()
  const pathname = useRouterState({ select: state => state.location.pathname })
  const queryClient = useQueryClient()
  const { locale, setLocale, t } = useAdminLocale()

  const [commandOpen, setCommandOpen] = useState(false)
  const [commandQuery, setCommandQuery] = useState('')
  const [debouncedCmdQuery, setDebouncedCmdQuery] = useState('')
  const [isDark, setIsDark] = useState<boolean>(false)

  // Synchronize topbar light/dark icon on mount and whenever theme changes (fixes dark-mode Moon inversion).
  useEffect(() => {
    const sync = () => setIsDark(resolveEffectiveColorScheme() === 'dark')
    sync()
    window.addEventListener('a7s:theme-changed', sync)
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', sync)
    return () => {
      window.removeEventListener('a7s:theme-changed', sync)
      mq?.removeEventListener?.('change', sync)
    }
  }, [])

  // Debounce live ⌘K user & order search
  useEffect(() => {
    const trimmed = commandQuery.trim()
    if (!commandOpen || trimmed.length < 2) {
      setDebouncedCmdQuery('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedCmdQuery(trimmed), 240)
    return () => window.clearTimeout(timer)
  }, [commandOpen, commandQuery])

  const session = sessionQuery.data
  const canSearchUsers = Boolean(session?.canPersist && session?.environment && hasAdminCapability(session, 'admin.users.read'))
  const canSearchOrders = Boolean(session?.canPersist && session?.environment && hasAdminCapability(session, 'admin.orders.read'))

  // Cancel and evict private caches whenever the acting principal changes (account switch).
  const actorId = session?.principal.actorId
  const previousActorIdRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!actorId) return
    if (previousActorIdRef.current && previousActorIdRef.current !== actorId) {
      void clearPrivateAdminQueries(queryClient, { includeSession: false })
    }
    previousActorIdRef.current = actorId
  }, [actorId, queryClient])

  // Session-expired (401) and cross-tab logout purge private caches immediately.
  useEffect(() => {
    let running = false
    const purgeAndRefreshSession = async () => {
      if (running) return
      running = true
      try {
        await clearPrivateAdminQueries(queryClient)
        await queryClient.invalidateQueries({ queryKey: ['admin-session'] })
      } finally {
        running = false
      }
    }
    const onSessionLost = () => {
      void clearPrivateAdminQueries(queryClient)
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'starter:account-changed') void purgeAndRefreshSession()
    }
    const bus = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('starter:account-changed') : null
    const onBusMessage = () => void purgeAndRefreshSession()
    window.addEventListener(ADMIN_SESSION_LOST_EVENT, onSessionLost)
    window.addEventListener('storage', onStorage)
    bus?.addEventListener('message', onBusMessage)
    return () => {
      window.removeEventListener(ADMIN_SESSION_LOST_EVENT, onSessionLost)
      window.removeEventListener('storage', onStorage)
      bus?.removeEventListener('message', onBusMessage)
      bus?.close()
    }
  }, [queryClient])

  const liveSearchQuery = useQuery({
    queryKey: ['admin-cmd-search', debouncedCmdQuery, canSearchUsers, canSearchOrders, actorId],
    enabled: commandOpen && debouncedCmdQuery.length >= 2 && (canSearchUsers || canSearchOrders),
    staleTime: 15_000,
    queryFn: async () => {
      const [usersRes, ordersRes] = await Promise.all([
        canSearchUsers
          ? adminFetch<{ items: Array<{ userId: string; displayName: string | null; status: string }> }>('/api/admin/users', {
              query: { page: 1, pageSize: 5, search: debouncedCmdQuery },
            }).catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
        canSearchOrders
          ? adminFetch<{ items: Array<{ id: string; sku: string; provider: string; status: string }> }>('/api/admin/orders', {
              query: { page: 1, pageSize: 5, search: debouncedCmdQuery },
            }).catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
      ])
      return { users: usersRes.items, orders: ordersRes.items }
    },
  })

  const navGroups = useMemo(() => buildNavGroups(session, t), [session, t])
  const breadcrumbs = useMemo(() => resolveBreadcrumbs(pathname, navGroups, t), [pathname, navGroups, t])

  const commandItems = useMemo<CommandItem[]>(() => {
    const out: CommandItem[] = []

    // Live matched users & orders first when searching
    for (const u of liveSearchQuery.data?.users ?? []) {
      out.push({
        id: `live-user-${u.userId}`,
        label: u.displayName || u.userId,
        subtitle: `${u.userId} · ${u.status}`,
        group: t('liveSearchUsers'),
        icon: Users,
        alwaysShow: true,
        onSelect: () => void navigate({ to: '/admin/users/$id', params: { id: u.userId } }),
      })
    }
    for (const o of liveSearchQuery.data?.orders ?? []) {
      out.push({
        id: `live-order-${o.id}`,
        label: `${o.sku} (${o.provider})`,
        subtitle: `${o.id} · ${o.status}`,
        group: t('liveSearchOrders'),
        icon: CreditCard,
        alwaysShow: true,
        onSelect: () => navigateInternalHref(navigate, `/admin/orders?order=${encodeURIComponent(o.id)}`),
      })
    }

    // Navigation items
    const navById = new Map(BUILTIN_NAV_ITEMS.map(item => [item.id, item]))
    for (const group of navGroups) {
      for (const item of group.items) {
        const def = navById.get(item.id)
        out.push({
          id: item.id,
          label: item.label,
          group: group.label,
          keywords: def?.keywords,
          icon: item.icon,
          onSelect: () => navigateInternalHref(navigate, item.href),
        })
      }
    }

    // 10 Settings groups quick-jump
    if (hasAdminCapability(session, 'admin.settings.read')) {
      for (const grp of SETTINGS_QUICK_JUMPS) {
        out.push({
          id: `settings-${grp.id}`,
          label: locale === 'zh' ? grp.zh : grp.en,
          group: t('settingsGroups'),
          keywords: [grp.id, grp.en, grp.zh, ...grp.keywords],
          icon: grp.id === 'appearance' ? Palette : Settings,
          onSelect: () => navigateInternalHref(navigate, `/admin/settings?group=${encodeURIComponent(grp.id)}`),
        })
      }
    }

    // Quick Actions
    out.push({
      id: 'action-toggle-theme',
      label: t('toggleDarkMode'),
      group: t('quickActions'),
      keywords: ['dark', 'light', 'theme', '暗黑', '深色', '浅色'],
      icon: isDark ? Sun : Moon,
      onSelect: () => {
        const nextDark = !isDark
        setIsDark(nextDark)
        applyThemeMode(nextDark ? 'dark' : 'light')
      },
    })
    out.push({
      id: 'action-toggle-locale',
      label: locale === 'zh' ? t('switchToEn') : t('switchToZh'),
      group: t('quickActions'),
      keywords: ['language', 'locale', 'zh', 'en', '中文', '英文', '语言'],
      icon: Globe,
      onSelect: () => setLocale(locale === 'zh' ? 'en' : 'zh'),
    })
    out.push({
      id: 'home-site',
      label: t('returnToPublicSite'),
      group: t('quickActions'),
      keywords: ['public', 'site', 'home', '前台', '首页'],
      icon: Home,
      onSelect: () => {
        window.location.href = '/'
      },
    })
    return out
  }, [isDark, liveSearchQuery.data, locale, navGroups, navigate, session, setLocale, t])

  function toggleColorScheme() {
    const nextDark = !isDark
    setIsDark(nextDark)
    applyThemeMode(nextDark ? 'dark' : 'light')
  }

  if (sessionQuery.isLoading) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-6 px-6 py-10">
        <Skeleton className="h-10 w-56" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
          {['a', 'b', 'c', 'd'].map(k => (
            <Skeleton key={k} className="h-28 rounded-[var(--radius-card)]" />
          ))}
        </div>
        <Skeleton className="h-72 rounded-[var(--radius-card)]" />
      </div>
    )
  }

  if (sessionQuery.isError || !session) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-[var(--radius-card)] bg-destructive/10 text-destructive-ink ring-1 ring-destructive/20">
          <ShieldAlert className="size-6" aria-hidden="true" />
        </div>
        <h1 className="font-display text-xl font-semibold tracking-tight text-foreground">
          {t('accessRequired')}
        </h1>
        <p className="text-sm leading-relaxed text-muted-foreground">{t('accessRequiredDesc')}</p>
        <div className="flex items-center gap-2 pt-2">
          <Button type="button" onClick={() => { window.location.href = '/account' }}>
            {t('signIn')}
          </Button>
          <Button type="button" variant="outline" onClick={() => { window.location.href = '/' }}>
            {t('backToSite')}
          </Button>
        </div>
      </main>
    )
  }

  const brandName = session.site?.brandName?.trim() || t('adminConsole')
  const brandInitials = avatarInitials(brandName, 'A7')
  const actorLabel =
    session.principal.displayName?.trim() ||
    (session.principal.isEnvOwner ? (locale === 'zh' ? '站主' : 'Site Owner') : session.principal.roles[0] || 'Admin')
  const rawActorRole = session.principal.roles[0] || (session.principal.isEnvOwner ? 'owner' : 'admin')
  const actorRole = translateRoleCode(rawActorRole, locale)
  const actorSeed = session.principal.userId || session.principal.actorId

  return (
    <AdminSessionContext.Provider
      value={{
        session,
        refreshSession: async () => {
          await queryClient.invalidateQueries({ queryKey: ['admin-session'] })
        },
      }}
    >
      <AppShell
        defaultCollapsed={session.site?.sidebarDefault === 'collapsed'}
        brand={
          <button
            type="button"
            onClick={() => void navigate({ to: '/admin' })}
            className="flex min-w-0 items-center gap-2.5 text-left"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-button)] bg-primary text-xs font-bold text-primary-foreground shadow-2xs">
              {brandInitials}
            </span>
            <div className="min-w-0">
              <span className="block truncate font-display text-sm font-semibold tracking-tight text-foreground">
                {brandName}
              </span>
              {session.site?.brandName ? (
                <span className="block truncate text-[11px] text-muted-foreground">{t('adminConsole')}</span>
              ) : null}
            </div>
          </button>
        }
        sidebarTop={
          <SidebarSearchTrigger
            label={t('quickJump')}
            onClick={() => setCommandOpen(true)}
          />
        }
        groupCollapseStorageKey="a7s:admin-sidebar-groups"
        groups={navGroups}
        activePath={pathname}
        onNavigate={href => navigateInternalHref(navigate, href)}
        mobileTitle={t('mobileNav')}
        topbarLeft={
          <div className="flex min-w-0 items-center gap-2">
            {session.environment ? (
              <Badge
                variant={session.environment === 'live' ? 'success' : 'warning'}
                className="text-[11px] uppercase"
              >
                {session.environment === 'live' ? (locale === 'zh' ? '正式环境' : 'LIVE') : (locale === 'zh' ? '测试环境' : 'TEST')}
              </Badge>
            ) : (
              <Badge variant="outline" className="text-[11px]">
                {t('readOnlyEnv')}
              </Badge>
            )}
            <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1 text-xs sm:flex">
              {breadcrumbs.map((crumb, idx) => (
                <span key={crumb.href ?? crumb.label} className="flex min-w-0 items-center gap-1">
                  {idx > 0 ? <ChevronRight className="size-3 shrink-0 text-muted-foreground/60" aria-hidden="true" /> : null}
                  {crumb.href ? (
                    <button
                      type="button"
                      onClick={() => navigateInternalHref(navigate, crumb.href!)}
                      className="truncate text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {crumb.label}
                    </button>
                  ) : (
                    <span
                      className={cn(
                        'truncate',
                        idx === breadcrumbs.length - 1 ? 'font-medium text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      {crumb.label}
                    </span>
                  )}
                </span>
              ))}
            </nav>
          </div>
        }
        topbarRight={
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('switchLang')}
              className="h-8 gap-1 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
              onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
            >
              <Globe className="size-3.5" aria-hidden="true" />
              <span>{locale === 'zh' ? '中文' : 'EN'}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('toggleTheme')}
              onClick={toggleColorScheme}
            >
              {isDark ? (
                <Sun className="size-4" aria-hidden="true" />
              ) : (
                <Moon className="size-4" aria-hidden="true" />
              )}
            </Button>
          </>
        }
        sidebarFooter={
          <div className="flex items-center justify-between gap-2 rounded-[var(--radius-card)] bg-muted/45 px-2.5 py-2 ring-1 ring-foreground/6">
            <div className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ring-1 ring-inset',
                  avatarToneClass(actorSeed),
                )}
              >
                {avatarInitials(actorLabel, actorSeed)}
              </span>
              <div className="min-w-0 leading-tight">
                <div className="truncate text-xs font-medium text-foreground">{actorLabel}</div>
                <div className="truncate text-[11px] text-muted-foreground">{actorRole}</div>
              </div>
            </div>
            <a
              href="/"
              title={t('visitSite')}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </div>
        }
      >
        <Outlet />
      </AppShell>

      <CommandMenu
        open={commandOpen}
        onOpenChange={setCommandOpen}
        items={commandItems}
        placeholder={t('commandPlaceholder')}
        onQueryChange={setCommandQuery}
        isSearching={liveSearchQuery.isFetching}
      />
    </AdminSessionContext.Provider>
  )
}

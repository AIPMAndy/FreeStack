import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { UiLocaleProvider } from '../../lib/ui-locale'
import {
  ADMIN_LOCALE_COOKIE,
  ADMIN_LOCALE_STORAGE_KEY as STORAGE_KEY,
  normalizeBootAdminLocale,
  readCookieValue,
  readHydratedAdminLocale,
} from './boot-locale'

export type AdminLocale = 'en' | 'zh'

export const ADMIN_LOCALE_OPTIONS: ReadonlyArray<{ readonly code: AdminLocale; readonly label: string; readonly short: string }> = [
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'zh', label: '简体中文', short: '中文' },
]



export function normalizeAdminLocale(raw: unknown): AdminLocale | null {
  return normalizeBootAdminLocale(raw)
}

const MESSAGES = {
  en: {
    // Shell & Chrome
    adminConsole: 'Admin Console',
    mobileNav: 'Admin Navigation',
    quickJump: 'Quick Jump',
    visitSite: 'Site',
    toggleTheme: 'Toggle color theme',
    switchLang: 'Switch language',
    readOnlyEnv: 'Read-Only Env',
    accessRequired: 'Administrator Access Required',
    accessRequiredDesc: 'Sign in with your site owner account or a verified RBAC administrator session to access this workspace.',
    signIn: 'Sign in',
    backToSite: 'Back to site',
    returnToPublicSite: 'Return to Public Site',
    toggleDarkMode: 'Toggle Light / Dark Mode',
    switchToZh: 'Switch Admin UI to 简体中文',
    switchToEn: 'Switch Admin UI to English',
    liveSearchUsers: 'Matching Users',
    liveSearchOrders: 'Matching Orders',
    settingsGroups: 'Settings Sections',
    quickActions: 'Quick Actions',
    commandPlaceholder: 'Jump to page, settings, or search user / order ID…',
    // Nav Groups
    'group.insights': 'Insights',
    'group.users': 'Users & Access',
    'group.billing': 'Commerce',
    'group.content': 'Content & Support',
    'group.system': 'System & Agents',
    // Nav Items
    'nav.overview': 'Overview',
    'nav.analytics': 'A7s Analytics',
    'nav.users': 'Users',
    'nav.roles': 'Roles',
    'nav.permissions': 'Permissions',
    'nav.orders': 'Orders',
    'nav.subscriptions': 'Subscriptions',
    'nav.credits': 'Credits Ledger',
    'nav.redeem': 'Redeem Codes',
    'nav.reviews': 'Billing Reviews',
    'nav.posts': 'Blog Posts',
    'nav.categories': 'Categories',
    'nav.waitlist': 'Waitlist Leads',
    'nav.tickets': 'Support Tickets',
    'nav.media-jobs': 'Media Jobs',
    'nav.agents': 'Agents & MCP',
    'nav.audit': 'Audit Log',
    'nav.settings': 'Settings',
    'nav.updates': 'Updates',
    // Overview & Analytics
    'overview.title': 'Overview',
    'overview.subtitle': 'Unified revenue, human & AI acquisition, and 7-dimension conversion funnel.',
    'overview.netRevenue': 'Net Paid Revenue',
    'overview.registeredUsers': 'Registered Users',
    'overview.activeSubs': 'Active Paid Subscriptions',
    'overview.a7sTraffic': 'A7s Human / AI Traffic',
    'overview.setupNeeded': 'Setup Needed',
    'overview.connectA7sHint': 'Connect A7s Analytics in Settings',
    'overview.dailyTrajectory': 'Daily Trajectory',
    'overview.dailyHint': 'Hover, drag, or use arrow keys across the entire period.',
    'overview.paidRevenue': 'Paid Revenue',
    'overview.signups': 'Signups',
    'overview.funnelTitle': 'A7s × Commerce Full Funnel (7-Dimension Drilldown)',
    'overview.funnelDesc': 'Track visitor → signup → activation → checkout → first paid order. Direct grants & redemptions excluded.',
    'overview.nextActions': 'Recommended Next Actions',
    'overview.clearFilters': 'Clear filters',
    'overview.breakdownTitle': 'Conversion Breakdown by',
    'overview.clickRowDrill': 'Click any row to filter the funnel',
    'analytics.title': 'A7s Analytics',
    'analytics.subtitle': 'Privacy-first human visitors, AI crawler reads, AI referrals, and actionable growth suggestions.',
    'analytics.openSettings': 'Configure A7s in Settings',
    'analytics.whatToTry': 'What to try next',
    'analytics.copyAgentTask': 'Copy Agent Task',
    'analytics.taskCopied': 'Agent task copied',
    // Common
    'common.save': 'Save Changes',
    'common.discard': 'Discard',
    'common.cancel': 'Cancel',
    'common.confirm': 'Confirm',
    'common.close': 'Close',
    'common.refresh': 'Refresh',
    'common.open': 'Open',
    'common.all': 'All',
    'common.unsavedChanges': 'unsaved change(s)',
    // Settings
    'settings.title': 'Dynamic Settings',
    'settings.subtitle': '10-group runtime configuration with encrypted secrets, DESIGN.md visual gallery, and live connectivity tests.',
    'settings.readOnlyBanner': 'Read-only environment: No D1 database is bound on this site. Showing effective Worker env vars and defaults.',
    'settings.mailPreviewTitle': '8-Language Transactional Mail Preview',
    'settings.mailPreviewDesc': 'Inspect rendered HTML templates live in a sandboxed frame before sending test emails.',
    // Roles & Users & Tickets
    'roles.title': 'RBAC Roles',
    'roles.subtitle': 'Manage administrator roles and permission matrices. Ceiling rules prevent granting permissions beyond your own.',
    'roles.newRole': 'New Role',
    'roles.deactivate': 'Deactivate',
    'roles.saveMatrix': 'Save Matrix',
    'users.title': 'Users',
    'users.subtitle': 'Search by user ID, display name, or exact email fingerprint. Click any user to open their 360° profile.',
    'orders.title': 'Orders',
    'orders.subtitle': 'Inspect charges and trigger idempotent full upstream refunds on Waffo, Dodo, or Stripe.',
    'tickets.title': 'Support Tickets',
    'tickets.subtitle': 'Reply to user tickets via atomic D1 batch commits with localized email notifications.',
    'posts.title': 'Blog Posts',
    'posts.subtitle': 'Manage static Markdown articles alongside optional D1 dynamic drafts and publications.',
    'updates.title': 'Starter Updates',
    'updates.subtitle': 'Compare your installed FreeStack starter template against upstream releases.',
    'agents.title': 'Agents & MCP Control Plane',
    'agents.subtitle': 'Manage dedicated service accounts, connect MCP or zero-dependency CLI clients, review high-risk proposals, and trace writes.',
    // Extended common strings
    'common.search': 'Search…',
    'common.updating': 'Updating',
    'common.noRecords': 'No matching records',
    'common.noRecordsDesc': 'Try adjusting your search query or filters.',
    'common.prev': 'Prev',
    'common.next': 'Next',
    'common.copy': 'Copy',
    'common.copied': 'Copied',
    'common.copiedToClipboard': 'Copied to clipboard',
    'common.auditReason': 'Audit Reason',
    'common.reasonPlaceholder': 'Enter audit reason (2–200 characters)…',
    'common.typeToConfirm': 'to confirm',
    'common.processing': 'Processing…',
    'common.edit': 'Edit',
    'common.delete': 'Delete',
    'common.retry': 'Retry',
    'common.banned': 'Banned',
    'common.deleted': 'Deleted',
    'common.loadMore': 'Load more',
    'common.newestFirst': 'Newest first',
    'common.oldestFirst': 'Oldest first',
    'common.noTimeline': 'No timeline activity yet',
    'common.noTimelineDesc': 'Events across billing, credits, tickets, and product actions will appear here chronologically.',
    'common.searchShort': 'Search',
  },
  zh: {
    // Shell & Chrome
    adminConsole: '管理后台',
    mobileNav: '后台导航',
    quickJump: '快速跳转',
    visitSite: '访问主站',
    toggleTheme: '切换明暗主题',
    switchLang: '切换语言',
    readOnlyEnv: '只读环境',
    accessRequired: '需要管理员权限',
    accessRequiredDesc: '请使用站主账号或已验证的 RBAC 管理员会话登录以进入管理工作台。',
    signIn: '前往登录',
    backToSite: '返回主站',
    returnToPublicSite: '返回前台首页',
    toggleDarkMode: '切换浅色 / 深色模式',
    switchToZh: '切换后台界面为 简体中文',
    switchToEn: 'Switch Admin UI to English',
    liveSearchUsers: '匹配用户',
    liveSearchOrders: '匹配订单',
    settingsGroups: '设置分组',
    quickActions: '快捷操作',
    commandPlaceholder: '搜索页面、设置分组，或直接粘贴用户 ID / 订单号…',
    // Nav Groups
    'group.insights': '数据洞察',
    'group.users': '用户与权限',
    'group.billing': '账务与变现',
    'group.content': '内容与客服',
    'group.system': '系统与 Agent',
    // Nav Items
    'nav.overview': '运营总览',
    'nav.analytics': 'A7s 行为分析',
    'nav.users': '用户管理',
    'nav.roles': '角色矩阵',
    'nav.permissions': '权限码',
    'nav.orders': '订单与退款',
    'nav.subscriptions': '订阅周期',
    'nav.credits': '积分流水',
    'nav.redeem': '兑换码',
    'nav.reviews': '异常复核',
    'nav.posts': '博客文章',
    'nav.categories': '博客分类',
    'nav.waitlist': 'Waitlist 线索',
    'nav.tickets': '客服工单',
    'nav.media-jobs': 'AI / 媒体任务',
    'nav.agents': 'Agent 与 MCP',
    'nav.audit': '审计日志',
    'nav.settings': '动态配置',
    'nav.updates': '版本更新',
    // Overview & Analytics
    'overview.title': '运营总览',
    'overview.subtitle': '一站式营收指标、人类与 AI 流量洞察，以及 7 维归因转化漏斗。',
    'overview.netRevenue': '实收净收入',
    'overview.registeredUsers': '注册用户数',
    'overview.activeSubs': '活跃付费订阅',
    'overview.a7sTraffic': 'A7s 人类 / AI 流量',
    'overview.setupNeeded': '待配置接入',
    'overview.connectA7sHint': '前往「动态配置」接入 A7s Analytics',
    'overview.dailyTrajectory': '每日趋势',
    'overview.dailyHint': '悬停、点击或使用左右方向键查看整段周期每一天的数据。',
    'overview.paidRevenue': '实收金额',
    'overview.signups': '新增注册',
    'overview.funnelTitle': 'A7s × Commerce 全链路转化漏斗（7 维下钻）',
    'overview.funnelDesc': '完整追踪 访客 → 注册 → 激活 → 结账 → 首次付费，已严格排除直授与兑换码。',
    'overview.nextActions': '建议优先处理的事项',
    'overview.clearFilters': '清空筛选',
    'overview.breakdownTitle': '按维度转化明细：',
    'overview.clickRowDrill': '点击任意行即可下钻筛选漏斗',
    'analytics.title': 'A7s 行为分析',
    'analytics.subtitle': '隐私优先的人类访客、AI 爬虫抓取、AI 引荐流量与可执行改版建议。',
    'analytics.openSettings': '前往配置 A7s Analytics',
    'analytics.whatToTry': '下一步建议（基于行为证据）',
    'analytics.copyAgentTask': '复制给本机 Agent',
    'analytics.taskCopied': '已复制 Agent 任务',
    // Common
    'common.save': '保存更改',
    'common.discard': '放弃更改',
    'common.cancel': '取消',
    'common.confirm': '确认',
    'common.close': '关闭',
    'common.refresh': '刷新',
    'common.open': '查看',
    'common.all': '全部',
    'common.unsavedChanges': '项未保存更改',
    // Settings
    'settings.title': '动态配置中心',
    'settings.subtitle': '10 大分组运行时配置、加密密钥管理、0 紫色 DESIGN.md 主题画廊与在线连通性实测。',
    'settings.readOnlyBanner': '只读环境：当前部署未绑定 D1 数据库，仅展示生效的 Worker 环境变量与默认值。',
    'settings.mailPreviewTitle': '8 语言事务邮件实时沙箱预览',
    'settings.mailPreviewDesc': '在发送真实测试邮件前，直接于隔离沙箱内检视当前品牌名与各语言邮件排版效果。',
    // Roles & Users & Tickets
    'roles.title': 'RBAC 角色与权限矩阵',
    'roles.subtitle': '按资源域集中管理管理员角色权限；权限天花板严格阻断任何越权授予。',
    'roles.newRole': '新建角色',
    'roles.deactivate': '停用角色',
    'roles.saveMatrix': '保存权限矩阵',
    'users.title': '用户管理',
    'users.subtitle': '支持按用户 ID、昵称或精确邮箱指纹检索；点击任意用户进入 360° 档案。',
    'orders.title': '订单与退款',
    'orders.subtitle': '查看 Waffo、Dodo 与 Stripe 支付明细，一键触发幂等全额上游退款与积分回收。',
    'tickets.title': '客服工单',
    'tickets.subtitle': '基于 D1 原子批次回复客户工单，自动触发对应语言的邮件通知。',
    'posts.title': '博客文章',
    'posts.subtitle': '统一管理静态 Markdown 文章与可选的 D1 动态草稿/发布内容。',
    'updates.title': '版本更新检查',
    'updates.subtitle': '无域名回传隐私比对当前安装的 FreeStack 模板版本与上游发行版。',
    'agents.title': 'Admin Agent 与 MCP 控制面',
    'agents.subtitle': '管理独立服务账号、接入远程 Streamable HTTP MCP / 零依赖 CLI、审批高危提案与审计回溯。',
    // Extended common strings
    'common.search': '搜索…',
    'common.updating': '更新中',
    'common.noRecords': '没有匹配的记录',
    'common.noRecordsDesc': '尝试调整搜索关键词或筛选条件。',
    'common.prev': '上一页',
    'common.next': '下一页',
    'common.copy': '复制',
    'common.copied': '已复制',
    'common.copiedToClipboard': '已复制到剪贴板',
    'common.auditReason': '审计理由',
    'common.reasonPlaceholder': '请输入审计理由（2–200 字符）…',
    'common.typeToConfirm': '以确认操作',
    'common.processing': '处理中…',
    'common.edit': '编辑',
    'common.delete': '删除',
    'common.retry': '重试',
    'common.banned': '已封禁',
    'common.deleted': '已注销',
    'common.loadMore': '加载更多',
    'common.newestFirst': '最新优先',
    'common.oldestFirst': '最早优先',
    'common.noTimeline': '暂无动态记录',
    'common.noTimelineDesc': '账单、积分、工单与产品操作事件将按时间顺序汇总在这里。',
    'common.searchShort': '搜索',
  },
} as const satisfies Record<AdminLocale, Record<string, string>>

export type AdminMessageKey = keyof typeof MESSAGES.en

interface AdminLocaleContextValue {
  readonly locale: AdminLocale
  readonly setLocale: (next: AdminLocale) => void
  readonly t: (key: AdminMessageKey) => string
}

const AdminLocaleContext = createContext<AdminLocaleContextValue>({
  locale: 'en',
  setLocale: () => {},
  t: key => MESSAGES.en[key],
})

function applyDomLocale(next: AdminLocale) {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.adminLocale = next
  document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en'
}

export function writeAdminLocaleCookie(next: AdminLocale) {
  if (typeof document === 'undefined') return
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : ''
  // biome-ignore lint/suspicious/noDocumentCookie: Scoped admin preference cookie with SameSite=Lax.
  document.cookie = `${ADMIN_LOCALE_COOKIE}=${encodeURIComponent(next)}; Path=/admin; Max-Age=31536000; SameSite=Lax${secure}`
}

export function AdminLocaleProvider({
  defaultLocale,
  children,
}: {
  readonly defaultLocale?: string | null
  readonly children: ReactNode
}) {
  // First render reads SSR-injected data-admin-locale on client and AsyncLocalStorage reader on server:
  // both resolve to the exact same string, so there is neither language flash nor hydration mismatch.
  const [locale, setLocaleState] = useState<AdminLocale>(() => readHydratedAdminLocale('en'))
  const explicitRef = useRef(false)
  const appliedSiteDefaultRef = useRef(false)
  const initialLangRef = useRef<string | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: Mount-only hydration reconciliation with server <html lang>.
  useEffect(() => {
    if (initialLangRef.current === null && typeof document !== 'undefined') {
      initialLangRef.current = document.documentElement.lang
    }
    if (typeof window !== 'undefined') {
      const queryLocale = normalizeAdminLocale(new URLSearchParams(window.location.search).get('lang'))
      const cookieLocale = normalizeAdminLocale(readCookieValue(document.cookie, ADMIN_LOCALE_COOKIE))
      const storedLocale = (() => {
        try {
          return normalizeAdminLocale(window.localStorage.getItem(STORAGE_KEY))
        } catch {
          return null
        }
      })()
      explicitRef.current = Boolean(queryLocale || cookieLocale || storedLocale)
      if (!cookieLocale && !queryLocale && storedLocale && storedLocale !== locale) {
        setLocaleState(storedLocale)
      } else if (cookieLocale || queryLocale) {
        setLocaleState(cookieLocale ?? queryLocale!)
      }
    }
    return () => {
      if (typeof document !== 'undefined' && initialLangRef.current !== null) {
        document.documentElement.lang = initialLangRef.current
      }
    }
  }, [])

  // Passive site default only applies when the user has made no explicit language choice.
  useEffect(() => {
    if (explicitRef.current || appliedSiteDefaultRef.current || !defaultLocale) return
    const fromSite = normalizeAdminLocale(defaultLocale)
    appliedSiteDefaultRef.current = true
    if (fromSite && fromSite !== locale) {
      setLocaleState(fromSite)
    }
  }, [defaultLocale, locale])

  useEffect(() => {
    applyDomLocale(locale)
  }, [locale])

  const setLocale = useCallback((next: AdminLocale) => {
    explicitRef.current = true
    appliedSiteDefaultRef.current = true
    setLocaleState(next)
    applyDomLocale(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Ignore restricted storage.
    }
    writeAdminLocaleCookie(next)
  }, [])

  const t = useCallback(
    (key: AdminMessageKey) => MESSAGES[locale][key] ?? MESSAGES.en[key],
    [locale],
  )

  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t])

  return createElement(
    UiLocaleProvider,
    { locale },
    createElement(AdminLocaleContext.Provider, { value }, children),
  )
}

export function useAdminLocale(): AdminLocaleContextValue {
  return useContext(AdminLocaleContext)
}

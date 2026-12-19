import { useQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CreditCard,
  Filter,
  Repeat,
  TrendingDown,
  TrendingUp,
  Users,
  X,
} from 'lucide-react'
import { useState } from 'react'
import { adminFetch, formatMoney, navigateInternalHref } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { AccessibleTrendChart } from '../../components/patterns/AccessibleTrendChart'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card'
import { NativeSelect } from '../../components/ui/native-select'
import { Skeleton } from '../../components/ui/skeleton'
import { cn } from '../../lib/cn'

export const Route = createFileRoute('/admin/')({
  component: AdminOverviewPage,
})

interface OverviewResponse {
  days: number
  hasCommerceDb: boolean
  a7s: {
    status: string
    current?: { visitors: number; pageviews: number; aiVisits: number; referred: number }
    previous?: { visitors: number; pageviews: number; aiVisits: number; referred: number }
  }
  kpis: {
    totalUsers: number
    newUsers: number
    prevNewUsers: number
    activePaidSubscriptions: number
    revenueByCurrency: Array<{ currency: string; currentMinor: number; previousMinor: number; paidOrders: number }>
    pendingReviews: number
    openTickets: number
  }
  series: Array<{ date: string; signups: number; revenueMinor: number; paidOrders: number }>
  nextSteps: Array<{ id: string; priority: 'high' | 'medium' | 'low'; title: string; description: string; href: string }>
}

type FunnelDimKey = 'utm_source' | 'utm_medium' | 'utm_campaign' | 'utm_term' | 'utm_content' | 'country' | 'locale'

interface FunnelResponse {
  days: number
  groupBy?: FunnelDimKey
  steps: Array<{ key: string; label: string; count: number | null; conversionFromPrevPct: number | null }>
  breakdown?: Array<{
    value: string
    signups: number
    activated: number
    checkouts: number
    paid: number
    signupToPaidPct: number
  }>
  facets: Record<FunnelDimKey, Array<{ value: string; count: number }>>
}

const FUNNEL_DIMS: Array<{ key: FunnelDimKey; en: string; zh: string }> = [
  { key: 'utm_source', en: 'UTM Source', zh: '来源 (UTM Source)' },
  { key: 'country', en: 'Country', zh: '国家/地区' },
  { key: 'locale', en: 'Locale', zh: '语言' },
  { key: 'utm_campaign', en: 'Campaign', zh: '活动 (Campaign)' },
  { key: 'utm_medium', en: 'Medium', zh: '媒介 (Medium)' },
  { key: 'utm_term', en: 'Term', zh: '关键词 (Term)' },
  { key: 'utm_content', en: 'Content', zh: '内容 (Content)' },
]

function DeltaBadge({ current, previous, zh }: { current: number; previous: number; zh: boolean }) {
  if (previous <= 0 && current <= 0) return null
  if (previous <= 0) {
    return (
      <Badge variant="success" className="gap-0.5 px-1.5 py-0 text-[10px]">
        <TrendingUp className="size-2.5" aria-hidden="true" />
        {zh ? '新增' : 'New'}
      </Badge>
    )
  }
  const pct = Math.round(((current - previous) / previous) * 100)
  if (pct === 0) {
    return (
      <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
        0%
      </Badge>
    )
  }
  return (
    <Badge variant={pct > 0 ? 'success' : 'destructive'} className="gap-0.5 px-1.5 py-0 text-[10px]">
      {pct > 0 ? (
        <TrendingUp className="size-2.5" aria-hidden="true" />
      ) : (
        <TrendingDown className="size-2.5" aria-hidden="true" />
      )}
      {pct > 0 ? `+${pct}%` : `${pct}%`}
    </Badge>
  )
}

function ratioPct(num: number | null | undefined, den: number | null | undefined): number | null {
  if (num === null || num === undefined || !den || den <= 0) return null
  return Math.round((num / den) * 1000) / 10
}

function formatRatioPct(pct: number | null): string {
  if (pct === null) return '—'
  return `${Number.isInteger(pct) ? pct.toFixed(0) : pct.toFixed(1)}%`
}

function barWidthStyle(pct: number | null): { width: string; minWidth?: string } {
  if (pct === null || pct <= 0) return { width: '0%' }
  const clamped = Math.min(100, pct)
  return { width: `${clamped}%`, minWidth: '4px' }
}

interface FunnelStepView {
  readonly key: string
  readonly caption: string
  readonly ratioText: string | null
  readonly barPct: number | null
  readonly note?: string
}

function buildFunnelStepView(
  key: string,
  count: number | null,
  values: Record<string, number | null>,
  hasActiveFilters: boolean,
  zh: boolean,
): FunnelStepView {
  if (key === 'visitors') {
    if (count === null || count === undefined) {
      return {
        key,
        caption: zh ? '漏斗入口' : 'Funnel Entry',
        ratioText: null,
        barPct: null,
        note: hasActiveFilters
          ? zh
            ? '按归因筛选时匿名访客不拆分统计'
            : 'Anonymous visitors are not segmented under attribution filters'
          : zh
            ? '未接入 A7s 访客报表（配置 A7S_SITE_ID 后开启）'
            : 'A7s visitor report not connected',
      }
    }
    return { key, caption: zh ? '漏斗入口基准' : 'Funnel entry baseline', ratioText: '100%', barPct: 100 }
  }

  if (key === 'signups') {
    const visitors = values.visitors ?? null
    if (visitors !== null && visitors > 0 && count !== null) {
      const pct = ratioPct(count, visitors)
      return {
        key,
        caption: zh ? '较访客' : 'vs visitors',
        ratioText: formatRatioPct(pct),
        barPct: pct,
      }
    }
    return {
      key,
      caption: zh ? '漏斗基准' : 'Funnel baseline',
      ratioText: count !== null && count > 0 ? '100%' : '—',
      barPct: count !== null && count > 0 ? 100 : null,
      note: zh ? '未含匿名访客分母' : 'Visitor denominator not available',
    }
  }

  if (key === 'active' || key === 'checkouts') {
    const signups = values.signups ?? null
    const pct = ratioPct(count, signups)
    return {
      key,
      caption: zh ? '占注册' : 'of signups',
      ratioText: formatRatioPct(pct),
      barPct: pct,
      note:
        key === 'checkouts' &&
        values.active !== null &&
        count !== null &&
        count > values.active
          ? zh
            ? '含直接结账但未计入激活的用户'
            : 'Includes direct checkouts not yet marked activated'
          : undefined,
    }
  }

  // paid
  const checkouts = values.checkouts ?? null
  if (checkouts !== null && checkouts > 0) {
    const pct = ratioPct(count, checkouts)
    return {
      key,
      caption: zh ? '较结账' : 'vs checkouts',
      ratioText: formatRatioPct(pct),
      barPct: pct,
    }
  }
  const pct = ratioPct(count, values.signups)
  return {
    key,
    caption: zh ? '占注册' : 'of signups',
    ratioText: formatRatioPct(pct),
    barPct: pct,
    note: zh ? '暂无结账分母' : 'No checkout denominator yet',
  }
}

function AdminOverviewPage() {
  const navigate = useNavigate()
  const { session } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'
  const [days, setDays] = useState<7 | 14 | 30>(7)
  const [chartMetric, setChartMetric] = useState<'revenue' | 'signups'>('revenue')
  const [groupBy, setGroupBy] = useState<FunnelDimKey>('utm_source')
  const [funnelFilters, setFunnelFilters] = useState<Record<string, string>>({})
  const [filterDimPicker, setFilterDimPicker] = useState<FunnelDimKey>('utm_source')

  const overviewQuery = useQuery({
    queryKey: ['admin-overview', days, session.principal.actorId],
    queryFn: () => adminFetch<OverviewResponse>('/api/admin/overview', { query: { days } }),
  })

  const funnelQuery = useQuery({
    queryKey: ['admin-funnel', days, groupBy, funnelFilters, session.principal.actorId],
    enabled: Boolean(session.canPersist && session.environment),
    queryFn: () =>
      adminFetch<FunnelResponse>('/api/admin/funnel', {
        query: { days, groupBy, ...funnelFilters },
      }),
  })

  const data = overviewQuery.data
  const revenues = data?.kpis.revenueByCurrency ?? []
  const primaryRev = revenues[0]
  const extraRevs = revenues.slice(1)

  const steps = funnelQuery.data?.steps ?? []
  const stepValues: Record<string, number | null> = {}
  for (const s of steps) stepValues[s.key] = s.count
  const activeDimLabel = FUNNEL_DIMS.find(d => d.key === groupBy)?.[locale] ?? groupBy
  const activeFilterEntries = Object.entries(funnelFilters)
  const pickerOptions = funnelQuery.data?.facets[filterDimPicker] ?? []

  function stepHref(key: string): string | null {
    if (key === 'visitors') return '/admin/analytics'
    if (key === 'signups' || key === 'active') return '/admin/users'
    if (key === 'checkouts' || key === 'paid') return '/admin/orders'
    return null
  }

  function localizedStepLabel(step: { key: string; label: string }): string {
    if (locale !== 'zh') return step.label
    const map: Record<string, string> = {
      visitors: '人类访客 (A7s)',
      signups: '注册用户',
      active: '已激活用户',
      checkouts: '发起结账',
      paid: '首次真实付费',
    }
    return map[step.key] ?? step.label
  }

  function localizeNextStep(step: OverviewResponse['nextSteps'][number]) {
    if (locale !== 'zh') {
      return { title: step.title, description: step.description, priorityLabel: step.priority }
    }
    const priorityMap: Record<'high' | 'medium' | 'low', string> = {
      high: '高优先',
      medium: '中优先',
      low: '低优先',
    }
    const priorityLabel = priorityMap[step.priority]
    switch (step.id) {
      case 'pending_reviews':
        return {
          title: `有 ${data?.kpis.pendingReviews ?? 0} 笔账单复核待处理`,
          description: '检查退款争议或订阅周期冲突记录，并填写明确的处理结论。',
          priorityLabel,
        }
      case 'open_tickets':
        return {
          title: `有 ${data?.kpis.openTickets ?? 0} 条待处理客服工单`,
          description: '在工单收件箱中直接回复客户咨询，系统将自动发送对应语言邮件通知。',
          priorityLabel,
        }
      case 'setup_a7s':
        return {
          title: '接入 A7s 行为分析',
          description: '在系统设置中配置 A7S_SITE_ID 与 A7S_STATS_API_KEY，解锁从访客到收入的全链路归因。',
          priorityLabel,
        }
      case 'connect_db':
        return {
          title: '尚未绑定 Commerce 数据库',
          description: '安装或绑定 COMMERCE_DB 后即可解锁用户目录、净收入指标与全链路转化漏斗。',
          priorityLabel,
        }
      default:
        return { title: step.title, description: step.description, priorityLabel }
    }
  }

  function toggleBreakdownFilter(value: string) {
    setFunnelFilters(prev => {
      const copy = { ...prev }
      if (copy[groupBy] === value) delete copy[groupBy]
      else copy[groupBy] = value
      return copy
    })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('overview.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('overview.subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {primaryRev ? (
            <Badge variant="outline" className="h-7 gap-1.5 font-mono text-[11px] tabular-nums">
              <span className="font-sans font-normal text-muted-foreground">{zh ? '计价币种' : 'Currency'}</span>
              {primaryRev.currency}
              {extraRevs.length > 0 ? <span className="text-muted-foreground">+{extraRevs.length}</span> : null}
            </Badge>
          ) : null}
          <div className="inline-flex rounded-[var(--radius-button)] bg-muted p-1 ring-1 ring-foreground/8">
            {([7, 14, 30] as const).map(d => (
              <button
                key={d}
                type="button"
                aria-pressed={days === d}
                onClick={() => setDays(d)}
                className={
                  days === d
                    ? 'min-h-8 rounded-[calc(var(--radius-button)-2px)] bg-card px-3 py-1 text-xs font-semibold text-foreground shadow-2xs max-sm:min-h-11'
                    : 'min-h-8 rounded-[calc(var(--radius-button)-2px)] px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground max-sm:min-h-11'
                }
              >
                {zh ? `${d} 天` : `${d}d`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 4 Core Business KPI Cards — all real <Link> navigations */}
      {overviewQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {['k1', 'k2', 'k3', 'k4'].map(k => (
            <Skeleton key={k} className="h-32 rounded-[var(--radius-card)]" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Link
            to="/admin/orders"
            className="group block rounded-[var(--radius-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Card className="h-full transition-colors group-hover:bg-accent/25 group-hover:ring-primary-ink/25">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {t('overview.netRevenue')} ({days}{zh ? '天' : 'd'})
                </CardTitle>
                <CreditCard className="size-4 text-muted-foreground" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-display text-2xl font-semibold tabular-nums">
                    {primaryRev ? formatMoney(primaryRev.currentMinor, primaryRev.currency, locale) : formatMoney(0, 'USD', locale)}
                  </span>
                  {primaryRev ? (
                    <DeltaBadge current={primaryRev.currentMinor} previous={primaryRev.previousMinor} zh={zh} />
                  ) : null}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {primaryRev
                    ? `${primaryRev.paidOrders} ${zh ? '笔真实收款（不含直授/兑换）' : 'paid charges (excl. admin/redeem)'}`
                    : zh
                      ? '暂未产生真实收款'
                      : 'No paid charges yet'}
                </p>
                {extraRevs.length > 0 ? (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {extraRevs.map(r => (
                      <Badge key={r.currency} variant="outline" className="text-[10px] tabular-nums">
                        {formatMoney(r.currentMinor, r.currency, locale)}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </Link>

          <Link
            to="/admin/users"
            className="group block rounded-[var(--radius-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Card className="h-full transition-colors group-hover:bg-accent/25 group-hover:ring-primary-ink/25">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground">{t('overview.registeredUsers')}</CardTitle>
                <Users className="size-4 text-muted-foreground" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <div className="flex items-baseline gap-2">
                  <span className="font-display text-2xl font-semibold tabular-nums">
                    {(data?.kpis.totalUsers ?? 0).toLocaleString()}
                  </span>
                  <DeltaBadge current={data?.kpis.newUsers ?? 0} previous={data?.kpis.prevNewUsers ?? 0} zh={zh} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                  +{data?.kpis.newUsers ?? 0}{' '}
                  {zh
                    ? `近 ${days} 天新增（上期 ${data?.kpis.prevNewUsers ?? 0}）`
                    : `in last ${days}d (prev ${data?.kpis.prevNewUsers ?? 0})`}
                </p>
              </CardContent>
            </Card>
          </Link>

          <Link
            to="/admin/subscriptions"
            className="group block rounded-[var(--radius-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Card className="h-full transition-colors group-hover:bg-accent/25 group-hover:ring-primary-ink/25">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground">{t('overview.activeSubs')}</CardTitle>
                <Repeat className="size-4 text-muted-foreground" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <div className="font-display text-2xl font-semibold tabular-nums">
                  {(data?.kpis.activePaidSubscriptions ?? 0).toLocaleString()}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge variant={(data?.kpis.pendingReviews ?? 0) > 0 ? 'destructive' : 'secondary'} className="text-[10px]">
                    {data?.kpis.pendingReviews ?? 0} {zh ? '待复核' : 'reviews'}
                  </Badge>
                  <Badge variant={(data?.kpis.openTickets ?? 0) > 0 ? 'warning' : 'secondary'} className="text-[10px]">
                    {data?.kpis.openTickets ?? 0} {zh ? '待办工单' : 'open tickets'}
                  </Badge>
                </div>
              </CardContent>
            </Card>
          </Link>

          {data?.a7s.status === 'ok' ? (
            <Link
              to="/admin/analytics"
              className="group block rounded-[var(--radius-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Card className="h-full transition-colors group-hover:bg-accent/25 group-hover:ring-primary-ink/25">
                <CardHeader className="flex flex-row items-center justify-between pb-2">
                  <CardTitle className="text-xs font-medium text-muted-foreground">{t('overview.a7sTraffic')}</CardTitle>
                  <Bot className="size-4 text-muted-foreground" aria-hidden="true" />
                </CardHeader>
                <CardContent>
                  {data.a7s.current ? (
                    <>
                      <div className="flex items-baseline gap-2">
                        <span className="font-display text-2xl font-semibold tabular-nums">
                          {data.a7s.current.visitors.toLocaleString()}
                        </span>
                        {data.a7s.previous ? (
                          <DeltaBadge current={data.a7s.current.visitors} previous={data.a7s.previous.visitors} zh={zh} />
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                        {zh
                          ? `AI 爬虫: ${data.a7s.current.aiVisits} · AI 引荐: ${data.a7s.current.referred}`
                          : `AI crawlers: ${data.a7s.current.aiVisits} · AI referrals: ${data.a7s.current.referred}`}
                      </p>
                    </>
                  ) : null}
                </CardContent>
              </Card>
            </Link>
          ) : (
            <Link
              to="/admin/settings"
              search={{ group: 'analytics' }}
              className="group block rounded-[var(--radius-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Card className="h-full transition-colors group-hover:bg-accent/25 group-hover:ring-primary-ink/25">
                <CardHeader className="flex flex-row items-center justify-between pb-2">
                  <CardTitle className="text-xs font-medium text-muted-foreground">{t('overview.a7sTraffic')}</CardTitle>
                  <Bot className="size-4 text-muted-foreground" aria-hidden="true" />
                </CardHeader>
                <CardContent>
                  <div className="flex items-center gap-2">
                    <span className="font-display text-lg font-semibold text-foreground">{t('overview.setupNeeded')}</span>
                    <Badge variant="info" className="text-[10px]">
                      A7s.ai
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{t('overview.connectA7sHint')}</p>
                </CardContent>
              </Card>
            </Link>
          )}
        </div>
      )}

      {/* Full-Width Responsive Pointer-Events + Keyboard Accessible Daily Trend Chart */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base">{t('overview.dailyTrajectory')}</CardTitle>
            <CardDescription>{t('overview.dailyHint')}</CardDescription>
          </div>
          <div className="inline-flex self-start rounded-[var(--radius-button)] bg-muted p-0.5 ring-1 ring-foreground/8 sm:self-auto">
            <button
              type="button"
              aria-pressed={chartMetric === 'revenue'}
              onClick={() => setChartMetric('revenue')}
              className={
                chartMetric === 'revenue'
                  ? 'min-h-8 rounded-[calc(var(--radius-button)-2px)] bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-2xs max-sm:min-h-11'
                  : 'min-h-8 rounded-[calc(var(--radius-button)-2px)] px-2.5 py-1 text-xs text-muted-foreground max-sm:min-h-11'
              }
            >
              {t('overview.paidRevenue')}
            </button>
            <button
              type="button"
              aria-pressed={chartMetric === 'signups'}
              onClick={() => setChartMetric('signups')}
              className={
                chartMetric === 'signups'
                  ? 'min-h-8 rounded-[calc(var(--radius-button)-2px)] bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-2xs max-sm:min-h-11'
                  : 'min-h-8 rounded-[calc(var(--radius-button)-2px)] px-2.5 py-1 text-xs text-muted-foreground max-sm:min-h-11'
              }
            >
              {t('overview.signups')}
            </button>
          </div>
        </CardHeader>
        <CardContent className="min-w-0">
          <AccessibleTrendChart
            title={
              chartMetric === 'revenue'
                ? `${t('overview.netRevenue')} (${days}${zh ? '天' : 'd'})`
                : `${t('overview.signups')} (${days}${zh ? '天' : 'd'})`
            }
            data={(data?.series ?? []).map(point => ({
              label: point.date,
              value: chartMetric === 'revenue' ? point.revenueMinor : point.signups,
              secondaryLabel:
                chartMetric === 'revenue' ? `${point.paidOrders} ${zh ? '单收款' : 'orders'}` : undefined,
            }))}
            valueFormatter={v =>
              chartMetric === 'revenue'
                ? formatMoney(v, primaryRev?.currency ?? 'USD', locale)
                : `${v} ${zh ? '人' : 'users'}`
            }
            axisValueFormatter={
              chartMetric === 'revenue'
                ? v => {
                    const major = v / 100
                    const sym = (primaryRev?.currency ?? 'USD') === 'USD' ? '$' : ''
                    return major >= 1000 ? `${sym}${(major / 1000).toFixed(1)}k` : `${sym}${Math.round(major)}`
                  }
                : undefined
            }
          />
          {chartMetric === 'revenue' && extraRevs.length > 0 ? (
            <p className="mt-2 text-[11px] text-muted-foreground">
              {zh
                ? `折线仅绘制主币种 ${primaryRev?.currency ?? 'USD'}；其他币种（${extraRevs.map(r => r.currency).join('、')}）不做汇率混算，可在上方卡片分别查看。`
                : `Trend plots primary currency ${primaryRev?.currency ?? 'USD'} only; additional currencies are never mixed without FX conversion.`}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {/* 7-Dimension Full-Funnel Drilldown with Explicit Denominator Captions */}
      {session.canPersist && session.environment ? (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <CardTitle className="text-base">{t('overview.funnelTitle')}</CardTitle>
              <CardDescription>{t('overview.funnelDesc')}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Filter className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <NativeSelect
                  size="sm"
                  aria-label={zh ? '筛选维度' : 'Filter dimension'}
                  wrapperClassName="w-36"
                  value={filterDimPicker}
                  onChange={e => setFilterDimPicker(e.target.value as FunnelDimKey)}
                >
                  {FUNNEL_DIMS.map(d => (
                    <option key={d.key} value={d.key}>
                      {d[locale]}
                    </option>
                  ))}
                </NativeSelect>
                <NativeSelect
                  size="sm"
                  aria-label={zh ? '筛选维度取值' : 'Filter dimension value'}
                  wrapperClassName="w-44"
                  value={funnelFilters[filterDimPicker] ?? '__ALL__'}
                  onChange={e => {
                    const nextVal = e.target.value
                    setFunnelFilters(prev => {
                      const copy = { ...prev }
                      if (nextVal === '__ALL__') delete copy[filterDimPicker]
                      else copy[filterDimPicker] = nextVal
                      return copy
                    })
                  }}
                >
                  <option value="__ALL__">{t('common.all')}</option>
                  {pickerOptions.map(opt => (
                    <option key={`${filterDimPicker}-${opt.value || '__empty__'}`} value={opt.value}>
                      {opt.value || (zh ? '（直接访问/无）' : '(Direct / None)')} ({opt.count})
                    </option>
                  ))}
                </NativeSelect>
              </div>
              {activeFilterEntries.length > 0 ? (
                <Button type="button" variant="outline" size="sm" className="h-8 text-xs max-sm:min-h-11" onClick={() => setFunnelFilters({})}>
                  {t('overview.clearFilters')}
                </Button>
              ) : null}
            </div>
          </CardHeader>

          <CardContent className="space-y-5">
            {activeFilterEntries.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {activeFilterEntries.map(([dim, val]) => {
                  const meta = FUNNEL_DIMS.find(d => d.key === dim)
                  return (
                    <Badge key={dim} variant="info" className="gap-1.5 pr-1 text-[11px]">
                      <span>
                        {meta?.[locale] ?? dim}: <strong>{val || (zh ? '直接访问' : 'Direct')}</strong>
                      </span>
                      <button
                        type="button"
                        aria-label={zh ? `移除 ${dim} 筛选` : `Remove ${dim} filter`}
                        onClick={() =>
                          setFunnelFilters(prev => {
                            const copy = { ...prev }
                            delete copy[dim]
                            return copy
                          })
                        }
                        className="rounded-full p-1 hover:bg-foreground/10"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    </Badge>
                  )
                })}
              </div>
            ) : null}

            {/* Stepped Funnel Cards — bar width and caption ratio share one exact basis */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {steps.map((step, idx) => {
                const view = buildFunnelStepView(step.key, step.count, stepValues, activeFilterEntries.length > 0, zh)
                const href = stepHref(step.key)
                return (
                  <button
                    key={step.key}
                    type="button"
                    disabled={!href}
                    onClick={() => {
                      if (href) navigateInternalHref(navigate, href)
                    }}
                    className={cn(
                      'group flex flex-col justify-between rounded-[var(--radius-card)] bg-card p-3.5 text-left ring-1 ring-foreground/10 transition-colors',
                      href && 'hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        <span className="mr-1 font-mono text-[10px] opacity-70">{idx + 1}.</span>
                        {localizedStepLabel(step)}
                      </span>
                      {view.ratioText ? (
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-foreground">{view.ratioText}</span>
                      ) : null}
                    </div>
                    <div className="mt-2 font-display text-2xl font-semibold tabular-nums text-foreground">
                      {step.count === null ? '—' : step.count.toLocaleString()}
                    </div>
                    <div className="mt-3 space-y-1.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/80">
                        <div
                          className="h-full rounded-full bg-primary transition-all duration-300"
                          style={barWidthStyle(view.barPct)}
                        />
                      </div>
                      <span className="block text-[11px] text-muted-foreground tabular-nums">
                        {view.ratioText && view.caption
                          ? zh
                            ? `${view.caption} ${view.ratioText}`
                            : `${view.ratioText} ${view.caption}`
                          : view.caption}
                      </span>
                      {view.note ? (
                        <span className="block text-[10px] leading-snug text-muted-foreground/90">{view.note}</span>
                      ) : null}
                    </div>
                  </button>
                )
              })}
            </div>

            {/* 7-Dimension Interactive Breakdown Table */}
            <div className="space-y-2.5 border-t border-border/70 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">{t('overview.breakdownTitle')}</span>
                  {FUNNEL_DIMS.map(dim => (
                    <button
                      key={dim.key}
                      type="button"
                      aria-pressed={groupBy === dim.key}
                      onClick={() => setGroupBy(dim.key)}
                      className={cn(
                        'min-h-7 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors max-sm:min-h-9',
                        groupBy === dim.key
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted/70 text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {dim[locale]}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-muted-foreground">{t('overview.clickRowDrill')}</span>
              </div>

              {(funnelQuery.data?.breakdown?.length ?? 0) > 0 ? (
                <div className="relative">
                  <div className="overflow-x-auto rounded-[var(--radius-card)] ring-1 ring-foreground/8">
                    <table className="w-full min-w-[660px] text-left text-xs">
                      <thead className="border-b border-border/80 bg-muted/35 text-[11px] text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2.5 font-medium">{activeDimLabel}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{zh ? '注册' : 'Signups'}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{zh ? '激活' : 'Activated'}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{zh ? '结账' : 'Checkout'}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{zh ? '首付' : 'Paid'}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{zh ? '注册→付费' : 'Signup → Paid'}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60 bg-card">
                        {funnelQuery.data!.breakdown!.map(row => {
                          const isSelected = funnelFilters[groupBy] === row.value
                          return (
                            <tr
                              key={`${groupBy}-${row.value || '__direct__'}`}
                              tabIndex={0}
                              onClick={() => toggleBreakdownFilter(row.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  toggleBreakdownFilter(row.value)
                                }
                              }}
                              className={cn(
                                'cursor-pointer transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none',
                                isSelected && 'bg-accent/55 font-medium',
                              )}
                            >
                              <td className="px-3 py-2.5 font-medium text-foreground">
                                {row.value || (zh ? '（直接访问 / 无标签）' : '(Direct / Unlabeled)')}
                                {isSelected ? (
                                  <span className="ml-2 text-[10px] font-normal text-primary-ink">{zh ? '已筛选' : 'Filtered'}</span>
                                ) : null}
                              </td>
                              <td className="px-3 py-2.5 text-right tabular-nums">{row.signups.toLocaleString()}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{row.activated.toLocaleString()}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{row.checkouts.toLocaleString()}</td>
                              <td className="px-3 py-2.5 text-right font-medium tabular-nums text-foreground">{row.paid.toLocaleString()}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums">
                                <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                                  {formatRatioPct(Math.round(row.signupToPaidPct * 10) / 10)}
                                </Badge>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 w-10 rounded-r-[var(--radius-card)] bg-gradient-to-l from-card via-card/65 to-transparent lg:hidden"
                  />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {zh ? '当前时间窗口暂无归因分组记录。' : 'No cohort breakdown rows in this period.'}
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Recommended Next Actions (with sanitized query-safe navigation) */}
      {(data?.nextSteps?.length ?? 0) > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('overview.nextActions')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {data?.nextSteps.map(step => {
              const localized = localizeNextStep(step)
              return (
                <div
                  key={step.id}
                  className="flex flex-col gap-3 rounded-[var(--radius-card)] bg-muted/30 p-3.5 ring-1 ring-foreground/8 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-ink" aria-hidden="true" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{localized.title}</span>
                        <Badge
                          variant={step.priority === 'high' ? 'destructive' : step.priority === 'medium' ? 'warning' : 'secondary'}
                          className="text-[10px]"
                        >
                          {localized.priorityLabel}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">{localized.description}</p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 gap-1"
                    onClick={() => navigateInternalHref(navigate, step.href)}
                  >
                    {t('common.open')}
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              )
            })}
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

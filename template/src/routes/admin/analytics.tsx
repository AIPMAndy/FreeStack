import { useQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  Bot,
  Check,
  Copy,
  Globe,
  Lightbulb,
  MonitorSmartphone,
  Settings,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { labels as a7sLabels } from '../../admin/copy'
import { adminFetch, navigateInternalHref } from '../../admin/ui/api'
import { useAdminLocale } from '../../admin/ui/i18n'
import { AccessibleTrendChart } from '../../components/patterns/AccessibleTrendChart'
import { EmptyState } from '../../components/patterns/EmptyState'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card'
import { Skeleton } from '../../components/ui/skeleton'

export const Route = createFileRoute('/admin/analytics')({
  component: AdminAnalyticsPage,
})

interface BreakdownItem {
  key: string
  visitors: number
  pageviews: number
}

interface ChannelActionGap {
  key: string
  pageviews: number
  deliveries: number
  densityPer100: number
}

interface A7sReportResponse {
  status: string
  period?: { from: string; to: string }
  previousPeriod?: { from: string; to: string }
  timezone?: string
  current?: { visitors: number; pageviews: number; aiVisits: number; referred: number; usd: number | null }
  previous?: { visitors: number; pageviews: number; aiVisits: number; referred: number; usd: number | null }
  sections?: {
    visitors?: Array<{ date: string; value: { human: number; ai: number } | null }>
    channel?: { items: BreakdownItem[] }
    page?: { items: BreakdownItem[] }
    country?: { items: BreakdownItem[] }
    device?: { items: BreakdownItem[] }
    actions?: {
      samples?: { human: number; ai: number }
      downloads?: { human: number; ai: number }
      completed?: { human: number; ai: number }
      byChannel?: Array<{ key: string; pageviews: number; downloads: number }>
    }
    bots?: number
  }
}

function DeltaPill({ current, previous, zh = false }: { current: number; previous?: number; zh?: boolean }) {
  if (previous === undefined || (previous === 0 && current === 0)) return null
  if (previous === 0) {
    return (
      <Badge variant="success" className="gap-0.5 px-1.5 py-0 text-[10px]">
        <TrendingUp className="size-2.5" aria-hidden="true" />
        {zh ? '新增' : 'New'}
      </Badge>
    )
  }
  const pct = Math.round(((current - previous) / previous) * 100)
  return (
    <Badge variant={pct >= 0 ? 'success' : 'destructive'} className="gap-0.5 px-1.5 py-0 text-[10px]">
      {pct >= 0 ? <TrendingUp className="size-2.5" aria-hidden="true" /> : <TrendingDown className="size-2.5" aria-hidden="true" />}
      {pct >= 0 ? `+${pct}%` : `${pct}%`}
    </Badge>
  )
}

function buildActionableInsight(
  data: A7sReportResponse,
  locale: 'en' | 'zh',
  days: number,
): { summary: string; taskPrompt: string; gaps: ChannelActionGap[] } | null {
  if (!data.current) return null
  const copy = a7sLabels(locale)
  const channels = data.sections?.actions?.byChannel ?? []
  const qualified: ChannelActionGap[] = channels
    .filter(c => c.pageviews >= 100)
    .map(c => ({
      key: c.key,
      pageviews: c.pageviews,
      deliveries: c.downloads,
      densityPer100: Math.round((c.downloads / Math.max(1, c.pageviews)) * 1000) / 10,
    }))
    .sort((a, b) => b.densityPer100 - a.densityPer100)

  const topPage = data.sections?.page?.items?.[0]?.key || '/'
  if (qualified.length >= 2) {
    const hi = qualified[0]!
    const lo = qualified[qualified.length - 1]!
    const diff = hi.densityPer100 > 0 ? Math.round(((hi.densityPer100 - lo.densityPer100) / hi.densityPer100) * 100) : 0
    if (diff >= 15) {
      const summary = copy.gap
        .replace('{lo}', lo.key)
        .replace('{hi}', hi.key)
        .replace('{a}', String(lo.densityPer100))
        .replace('{b}', String(hi.densityPer100))
        .replace('{diff}', String(diff))
        .replace('{entry}', topPage === '/' ? copy.home : topPage)
      const taskPrompt = [
        `# A7s Analytics Evidence (${days}d: ${data.period?.from ?? ''} → ${data.period?.to ?? ''})`,
        `- Top channel delivery density: ${hi.key} (${hi.densityPer100} / 100 views across ${hi.pageviews} views)`,
        `- Lagging channel delivery density: ${lo.key} (${lo.densityPer100} / 100 views across ${lo.pageviews} views, -${diff}%)`,
        `- Primary entry page: ${topPage}`,
        '',
        copy.draft,
      ].join('\n')
      return { summary, taskPrompt, gaps: qualified }
    }
  }

  const samples = data.sections?.actions?.samples?.human ?? 0
  const downloads = data.sections?.actions?.downloads?.human ?? 0
  const fallbackSummary =
    downloads > 0 && samples === 0
      ? copy.checkSample
      : data.current.aiVisits > 0 && data.current.referred === 0
        ? locale === 'zh'
          ? `过去 ${days} 天已检测到 ${data.current.aiVisits} 次 AI 爬虫读取，但尚未带来 AI 引荐人类访客。建议检查首页与 /pricing 的结构化摘要、llms.txt 与明确品牌实体描述。`
          : `Observed ${data.current.aiVisits} AI crawler reads in the last ${days}d with 0 AI-referred human visits yet. Review landing copy clarity, structured metadata, and /agent.md discovery snippets.`
        : copy.check

  const fallbackPrompt = [
    `# A7s Analytics Local Review (${days}d: ${data.period?.from ?? ''} → ${data.period?.to ?? ''})`,
    `- Human visitors: ${data.current.visitors} (${data.current.pageviews} pageviews)`,
    `- AI crawler visits: ${data.current.aiVisits} · AI-referred humans: ${data.current.referred}`,
    `- Top entry page: ${topPage}`,
    `- Finding: ${fallbackSummary}`,
    '',
    copy.draft,
  ].join('\n')

  return { summary: fallbackSummary, taskPrompt: fallbackPrompt, gaps: qualified }
}

function BreakdownCard({ title, items }: { title: string; items: readonly BreakdownItem[] }) {
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const max = Math.max(1, ...items.map(i => i.visitors))
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {items.length === 0 ? (
          <p className="text-xs text-muted-foreground">{zh ? '当前时间范围内暂无记录' : 'No records in this range'}</p>
        ) : (
          items.slice(0, 8).map(item => (
            <div key={item.key} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="truncate font-medium text-foreground">{item.key}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {item.visitors.toLocaleString()} {zh ? '访客' : 'visitors'} · {item.pageviews.toLocaleString()} {zh ? '浏览' : 'pv'}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary/80"
                  style={{ width: `${Math.max(4, Math.round((item.visitors / max) * 100))}%` }}
                />
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  )
}

function AdminAnalyticsPage() {
  const navigate = useNavigate()
  const { locale, t } = useAdminLocale()
  const [days, setDays] = useState<7 | 14 | 30>(7)
  const [copiedTask, setCopiedTask] = useState(false)

  const reportQuery = useQuery({
    queryKey: ['admin-a7s-report', days],
    queryFn: () => adminFetch<A7sReportResponse>('/api/admin/analytics/report', { query: { days } }),
  })

  const data = reportQuery.data
  const insight = data?.status === 'ok' ? buildActionableInsight(data, locale, days) : null

  async function handleCopyTask(prompt: string) {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopiedTask(true)
      toast.success(t('analytics.taskCopied'))
      window.setTimeout(() => setCopiedTask(false), 2000)
    } catch {
      toast.error(locale === 'zh' ? '剪贴板访问不可用，请手动复制任务文本' : 'Clipboard access unavailable')
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('analytics.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('analytics.subtitle')}</p>
        </div>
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
              {locale === 'zh' ? `${d} 天` : `${d}d`}
            </button>
          ))}
        </div>
      </div>

      {reportQuery.isLoading ? (
        <Skeleton className="h-64 rounded-[var(--radius-card)]" />
      ) : data?.status !== 'ok' || !data.current ? (
        <EmptyState
          icon={Sparkles}
          title={
            data?.status === 'setup'
              ? locale === 'zh'
                ? '尚未接入 A7s Analytics'
                : 'A7s Analytics is not configured yet'
              : locale === 'zh'
                ? data?.status === 'unavailable' || reportQuery.isError
                  ? '暂时无法获取 A7s 报表（上游不可达或网络异常）'
                  : `分析服务状态：${data?.status ?? 'unavailable'}`
                : `Analytics status: ${data?.status ?? 'unavailable'}`
          }
          description={
            locale === 'zh'
              ? '前往「动态配置 → A7s 行为分析」填写 A7S_SITE_ID、A7S_DOMAIN 与 A7S_STATS_API_KEY，用 A7s.ai 分析用户行为，知道该改什么。'
              : 'Set A7S_SITE_ID, A7S_DOMAIN, and A7S_STATS_API_KEY in Admin Settings to analyze real human & AI behavior and know what to improve next.'
          }
          action={
            <Button
              type="button"
              size="sm"
              className="gap-1.5"
              onClick={() => navigateInternalHref(navigate, '/admin/settings?group=analytics')}
            >
              <Settings className="size-3.5" aria-hidden="true" />
              {t('analytics.openSettings')}
            </Button>
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {locale === 'zh' ? '人类独立访客' : 'Human Visitors'}
                </CardTitle>
                <Globe className="size-4 text-muted-foreground" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <div className="flex items-baseline gap-2">
                  <span className="font-display text-2xl font-semibold tabular-nums">
                    {data.current.visitors.toLocaleString()}
                  </span>
                  <DeltaPill current={data.current.visitors} previous={data.previous?.visitors} zh={locale === 'zh'} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                  {data.current.pageviews.toLocaleString()} {locale === 'zh' ? '次浏览' : 'pageviews'}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {locale === 'zh' ? 'AI 爬虫抓取' : 'AI Crawler Visits'}
                </CardTitle>
                <Bot className="size-4 text-muted-foreground" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <div className="flex items-baseline gap-2">
                  <span className="font-display text-2xl font-semibold tabular-nums">
                    {data.current.aiVisits.toLocaleString()}
                  </span>
                  <DeltaPill current={data.current.aiVisits} previous={data.previous?.aiVisits} zh={locale === 'zh'} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {locale === 'zh' ? 'LLM 抓取与 AI 搜索索引' : 'LLM fetches & search indexers'}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {locale === 'zh' ? 'AI 引荐访客' : 'AI-Referred Humans'}
                </CardTitle>
                <Sparkles className="size-4 text-muted-foreground" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <div className="flex items-baseline gap-2">
                  <span className="font-display text-2xl font-semibold tabular-nums">
                    {data.current.referred.toLocaleString()}
                  </span>
                  <DeltaPill current={data.current.referred} previous={data.previous?.referred} zh={locale === 'zh'} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {locale === 'zh' ? '来自 AI 助手的真实访客' : 'Visitors arriving from AI assistants'}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {locale === 'zh' ? '其他自动化 Bot' : 'Automated Bots'}
                </CardTitle>
                <MonitorSmartphone className="size-4 text-muted-foreground" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <div className="font-display text-2xl font-semibold tabular-nums">
                  {(data.sections?.bots ?? 0).toLocaleString()}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{locale === 'zh' ? '时区' : 'Timezone'}: {data.timezone}</p>
              </CardContent>
            </Card>
          </div>

          {/* Actionable Next Step + Copy Agent Task Card (A7s signature workflow) */}
          {insight ? (
            <Card className="bg-card ring-1 ring-primary/20">
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Lightbulb className="size-4 text-warning-ink" aria-hidden="true" />
                    {t('analytics.whatToTry')}
                  </CardTitle>
                  <CardDescription className="text-xs leading-relaxed text-foreground/85">
                    {insight.summary}
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  size="sm"
                  className="shrink-0 gap-1.5"
                  onClick={() => void handleCopyTask(insight.taskPrompt)}
                >
                  {copiedTask ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                  {copiedTask ? t('analytics.taskCopied') : t('analytics.copyAgentTask')}
                </Button>
              </CardHeader>
              {insight.gaps.length > 0 ? (
                <CardContent className="pt-0">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {insight.gaps.slice(0, 3).map(item => (
                      <div key={item.key} className="rounded-lg bg-muted/40 px-3 py-2 text-xs ring-1 ring-foreground/6">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-foreground">{item.key}</span>
                          <Badge variant="info" className="text-[10px] tabular-nums">
                            {item.densityPer100} / 100 pv
                          </Badge>
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                          {item.deliveries} {locale === 'zh' ? '次完成动作' : 'deliveries'} · {item.pageviews} {locale === 'zh' ? '次浏览' : 'views'}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              ) : null}
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {locale === 'zh' ? '人类与 AI 访客趋势' : 'Human vs AI Visits Trend'}
              </CardTitle>
              <CardDescription>
                {data.period ? `${data.period.from} → ${data.period.to}` : ''}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AccessibleTrendChart
                title={locale === 'zh' ? '每日人类访客' : 'Daily Human Visitors'}
                data={(data.sections?.visitors ?? []).map(p => ({
                  label: p.date,
                  value: p.value?.human ?? 0,
                  secondaryLabel: p.value ? `${p.value.ai} AI` : undefined,
                }))}
                valueFormatter={v => `${v.toLocaleString()} ${locale === 'zh' ? '访客' : 'human'}`}
              />
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <BreakdownCard title={locale === 'zh' ? '获客渠道' : 'Acquisition Channels'} items={data.sections?.channel?.items ?? []} />
            <BreakdownCard title={locale === 'zh' ? '热门公开页面' : 'Top Public Pages'} items={data.sections?.page?.items ?? []} />
            <BreakdownCard title={locale === 'zh' ? '国家与地区' : 'Countries'} items={data.sections?.country?.items ?? []} />
            <BreakdownCard title={locale === 'zh' ? '设备类型' : 'Devices'} items={data.sections?.device?.items ?? []} />
          </div>
        </>
      )}
    </div>
  )
}

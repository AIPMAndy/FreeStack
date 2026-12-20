import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ArrowUpCircle, CheckCircle2, RefreshCw, ShieldCheck, Sparkles, Terminal, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { adminFetch } from '../../admin/ui/api'
import { useAdminLocale } from '../../admin/ui/i18n'
import type { UpdatesCheckResult } from '../../admin/updates'
import { CopyButton } from '../../components/patterns/CopyButton'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card'
import { Skeleton } from '../../components/ui/skeleton'
import { starter } from '../../starter-meta'

export const Route = createFileRoute('/admin/updates')({
  component: AdminUpdatesPage,
})

function AdminUpdatesPage() {
  const queryClient = useQueryClient()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'

  const updatesQuery = useQuery({
    queryKey: ['admin-updates'],
    queryFn: () => adminFetch<UpdatesCheckResult>('/api/admin/updates'),
  })

  const forceCheckMutation = useMutation({
    mutationFn: () => adminFetch<UpdatesCheckResult>('/api/admin/updates', { query: { force: true } }),
    onSuccess: fresh => {
      queryClient.setQueryData(['admin-updates'], fresh)
      toast.success(
        fresh.status === 'ok'
          ? zh ? '已刷新上游版本信息' : 'Release status refreshed'
          : zh ? '上游版本源暂时不可达' : 'Upstream release feed unreachable',
      )
    },
    onError: err => toast.error(err.message),
  })

  const data = updatesQuery.data
  const busy = updatesQuery.isFetching || forceCheckMutation.isPending
  const unreachable = updatesQuery.isError || (!updatesQuery.isLoading && data?.status === 'unavailable')
  const initialLoading = updatesQuery.isLoading && !data

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {zh ? '版本检查与升级' : 'Starter Updates'}
          </h1>
          <p className="text-sm text-muted-foreground">
            {zh
              ? '对比当前项目已安装的 FreeStack 底座版本与上游最新版本。'
              : 'Compare your installed FreeStack starter template against upstream releases.'}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={busy}
          onClick={() => forceCheckMutation.mutate()}
        >
          <RefreshCw className={busy ? 'size-3.5 animate-spin' : 'size-3.5'} aria-hidden="true" />
          {zh ? '立即检查' : 'Check Now'}
        </Button>
      </div>

      {initialLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-56 rounded-2xl" />
          <p className="text-center text-xs text-muted-foreground">{zh ? '正在检查上游发布版本…' : 'Checking upstream releases…'}</p>
        </div>
      ) : unreachable ? (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <WifiOff className="size-5 text-warning-ink" aria-hidden="true" />
                {zh ? '暂时无法确认上游版本状态' : 'Upstream Release Status Unavailable'}
              </CardTitle>
              <Badge variant="warning">{zh ? '未确认是否最新' : 'Latest unknown'}</Badge>
            </div>
            <CardDescription>
              {zh
                ? '当前无法连接到上游 GitHub Releases API（可能处于离线环境、网络受限、API 限流或服务暂不可用）。这不代表你已是最新版本，请在网络恢复后点击「立即检查」。'
                : 'Could not reach the upstream GitHub Releases API (offline, restricted network, rate limit, or outage). This does not mean you are on the latest version — retry when online.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{zh ? `当前安装版本：v${data?.currentVersion ?? starter.version}` : `Installed version: v${data?.currentVersion ?? starter.version}`}</span>
              <Badge variant="secondary">{zh ? '本地已知版本' : 'Local version'}</Badge>
            </div>
            {data?.upgradeCommand ? (
              <div className="flex flex-col gap-2 rounded-xl bg-muted/50 p-3.5 ring-1 ring-foreground/8 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-2 text-xs">
                  <Terminal className="size-4 shrink-0 text-foreground" aria-hidden="true" />
                  <code className="break-all font-mono text-foreground">{data.upgradeCommand}</code>
                </div>
                <CopyButton value={data.upgradeCommand} label={zh ? '复制升级命令' : 'Copy Command'} size="sm" />
              </div>
            ) : null}
            <div>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => forceCheckMutation.mutate()}>
                <RefreshCw className={busy ? 'mr-1.5 size-3.5 animate-spin' : 'mr-1.5 size-3.5'} aria-hidden="true" />
                {zh ? '重新尝试连接' : 'Retry Connection'}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : data ? (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                {!data.upToDate ? (
                  <ArrowUpCircle className="size-5 text-primary-ink" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="size-5 text-success-ink" aria-hidden="true" />
                )}
                {!data.upToDate
                  ? zh
                    ? `发现新版本：v${data.latestVersion}（落后 ${data.behindCount} 个版本）`
                    : `Update Available: v${data.latestVersion} (${data.behindCount} behind)`
                  : zh
                    ? '已是最新版本'
                    : 'Up to Date'}
              </CardTitle>
              <div className="flex items-center gap-1.5">
                {data.cached ? (
                  <Badge variant="secondary">{zh ? '缓存结果' : 'Cached'}</Badge>
                ) : null}
                <Badge variant={!data.upToDate ? 'info' : 'success'}>
                  {zh ? `当前版本：v${data.currentVersion}` : `Installed: v${data.currentVersion}`}
                </Badge>
              </div>
            </div>
            <CardDescription>
              {zh
                ? `上游最新版本：v${data.latestVersion}${data.cached ? '（来自本地缓存的上次成功结果）' : ''}`
                : `Latest upstream release: v${data.latestVersion} ${data.cached ? '(from cached last-known-good feed)' : ''}`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-col gap-2 rounded-xl bg-muted/50 p-3.5 ring-1 ring-foreground/8 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <Terminal className="size-4 shrink-0 text-foreground" aria-hidden="true" />
                <code className="truncate font-mono text-foreground" title={data.upgradeCommand}>{data.upgradeCommand}</code>
              </div>
              <CopyButton value={data.upgradeCommand} label={zh ? '复制升级命令' : 'Copy Command'} size="sm" />
            </div>

            <div className="flex items-start gap-2 rounded-xl bg-info/8 p-3 text-xs text-muted-foreground ring-1 ring-info/20">
              <Sparkles className="mt-0.5 size-4 shrink-0 text-info-ink" aria-hidden="true" />
              <span>
                {zh ? (
                  <>
                    <strong>推荐使用 AI 交互升级：</strong>在本地代码助手中直接调用内置的{' '}
                    <code className="font-mono text-foreground">upgrade-freestack</code> Skill，自动完成三方合并、迁移核验与安全扫描。
                  </>
                ) : (
                  <>
                    <strong>Agent-assisted upgrade:</strong> Invoke the bundled{' '}
                    <code className="font-mono text-foreground">upgrade-freestack</code> skill in your local coding agent for guided three-way merges and preflight verification.
                  </>
                )}
              </span>
            </div>

            {data.releases.length > 0 ? (
              <div className="space-y-2">
                {data.releases.slice(0, 5).map(rel => (
                  <div
                    key={rel.version}
                    className="rounded-xl bg-card p-3.5 text-xs ring-1 ring-foreground/8"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">{rel.title}</span>
                      <span className="font-mono text-muted-foreground">v{rel.version} · {rel.date}</span>
                    </div>
                    {rel.summary ? <p className="mt-1 text-muted-foreground">{rel.summary}</p> : null}
                  </div>
                ))}
              </div>
            ) : null}

            <div className="flex items-start gap-2 rounded-xl bg-success/8 p-3 text-xs text-muted-foreground ring-1 ring-success/20">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success-ink" aria-hidden="true" />
              <span>
                {zh ? (
                  <>
                    <strong>零遥测隐私保证：</strong>版本检查仅向上游公开发布清单发起匿名 GET 请求，绝不上报你的域名、流量指标或任何密钥。
                  </>
                ) : (
                  <>
                    <strong>Zero telemetry guarantee:</strong> Update checks issue a plain unauthenticated GET request to the public release feed and never transmit your site domain, traffic metrics, or secrets.
                  </>
                )}
              </span>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

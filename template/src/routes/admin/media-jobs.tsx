import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useRouterState } from '@tanstack/react-router'
import { RefreshCw, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, formatEpoch, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { translateStatus } from '../../admin/ui/labels'
import { useConfirm } from '../../components/patterns/ConfirmDialog'
import { CopyButton } from '../../components/patterns/CopyButton'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { NativeSelect } from '../../components/ui/native-select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../components/ui/sheet'

export const Route = createFileRoute('/admin/media-jobs')({
  validateSearch: (search: Record<string, unknown>): { search?: string; status?: string; accountId?: string } => ({
    search: typeof search.search === 'string' && search.search ? search.search : undefined,
    status: typeof search.status === 'string' && search.status ? search.status : undefined,
    accountId: typeof search.accountId === 'string' && search.accountId ? search.accountId : undefined,
  }),
  component: AdminMediaJobsPage,
})

interface MediaJobSummary {
  id: string
  accountId: string
  kind: string
  status: string
  units: number
  step: number
  total: number
  issue: string | null
  canRetry: boolean
  canCancel: boolean
  createdAt: number
}

function jobBadgeVariant(status: string) {
  if (status === 'failed' || status === 'needs_review') return 'destructive' as const
  if (status === 'succeeded') return 'success' as const
  if (status === 'queued' || status === 'processing') return 'info' as const
  return 'secondary' as const
}

function AdminMediaJobsPage() {
  const queryClient = useQueryClient()
  const { session, refreshSession } = useAdminSession()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const canWrite = hasAdminCapability(session, 'admin.media.write')
  const { confirm, confirmDialog } = useConfirm()

  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const urlParams = new URLSearchParams(searchStr)
  const urlSearch = urlParams.get('search') ?? urlParams.get('accountId') ?? ''
  const urlStatus = urlParams.get('status') ?? ''

  const [page, setPage] = useState(1)
  const [search, setSearch] = useState(urlSearch)
  const [status, setStatus] = useState(urlStatus)
  const [inspectJob, setInspectJob] = useState<MediaJobSummary | null>(null)

  useEffect(() => {
    setSearch(urlSearch)
    setStatus(urlStatus)
    setPage(1)
  }, [urlSearch, urlStatus])

  const jobsQuery = useQuery({
    queryKey: ['admin-media-jobs', page, search, status],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{
        items: MediaJobSummary[]
        total: number
        statusCounts: Record<string, number>
      }>('/api/admin/media-jobs', {
        query: { page, pageSize: 25, search: search || undefined, status: status || undefined },
      }),
  })

  const actionMutation = useMutation({
    mutationFn: (payload: { id: string; action: 'retry' | 'cancel'; reason: string }) =>
      adminFetch(`/api/admin/media-jobs/${encodeURIComponent(payload.id)}/${payload.action}`, {
        method: 'POST',
        body: { reason: payload.reason },
      }),
    onSuccess: async (_res, vars) => {
      toast.success(
        vars.action === 'retry'
          ? zh ? '任务已安全重新入队' : 'Job re-queued safely'
          : zh ? '任务已取消' : 'Job canceled',
      )
      setInspectJob(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-media-jobs'] }),
        refreshSession(),
      ])
    },
    onError: err => toast.error(err.message),
  })

  async function triggerAction(job: MediaJobSummary, action: 'retry' | 'cancel') {
    const res = await confirm({
      title:
        action === 'retry'
          ? zh ? '重试媒体任务' : 'Retry Media Job'
          : zh ? '取消运行中任务' : 'Cancel Active Job',
      description: zh ? `任务 ${job.id}（${job.kind}）。基于乐观并发版本号（CAS）校验执行，重复提交不会重复扣费。` : `Job ${job.id} (${job.kind}). Uses optimistic revision CAS.`,
      confirmLabel: action === 'retry' ? (zh ? '重新入队' : 'Re-queue Job') : (zh ? '取消任务' : 'Cancel Job'),
      destructive: action === 'cancel',
      requireReason: true,
    })
    if (res.confirmed) {
      actionMutation.mutate({ id: job.id, action, reason: res.reason })
    }
  }

  const columns: readonly DataTableColumn<MediaJobSummary>[] = [
    {
      id: 'job',
      header: zh ? '任务' : 'Job',
      cell: row => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1 font-mono text-xs text-foreground">
            <span>{row.id.slice(0, 14)}…</span>
            <CopyButton value={row.id} />
          </div>
          <div className="text-xs text-muted-foreground">
            {row.kind} · {zh ? '步骤' : 'step'} {row.step}/{row.total} · {row.units} {zh ? '积分' : 'credits'}
          </div>
        </div>
      ),
    },
    {
      id: 'status',
      header: zh ? '状态' : 'Status',
      cell: row => (
        <div className="space-y-0.5">
          <Badge variant={jobBadgeVariant(row.status)}>{translateStatus(row.status, locale)}</Badge>
          {row.issue ? <div className="max-w-xs truncate font-mono text-[11px] text-destructive-ink">{row.issue}</div> : null}
        </div>
      ),
    },
    {
      id: 'created',
      header: zh ? '创建时间' : 'Created',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.createdAt, locale),
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: row =>
        canWrite ? (
          <div className="flex items-center justify-end gap-1">
            {row.canRetry ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-xs"
                onClick={e => {
                  e.stopPropagation()
                  void triggerAction(row, 'retry')
                }}
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                {zh ? '重试' : 'Retry'}
              </Button>
            ) : null}
            {row.canCancel ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 text-xs text-destructive-ink"
                onClick={e => {
                  e.stopPropagation()
                  void triggerAction(row, 'cancel')
                }}
              >
                <XCircle className="size-3" aria-hidden="true" />
                {zh ? '取消' : 'Cancel'}
              </Button>
            ) : null}
          </div>
        ) : null,
    },
  ]

  const counts = jobsQuery.data?.statusCounts ?? {}

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
          {zh ? 'AI 与媒体任务队列' : 'AI & Media Jobs'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {zh
            ? '监控异步生成渲染管线，定位报错并对符合条件的任务执行 CAS 安全重试。'
            : 'Monitor asynchronous rendering pipelines, diagnose failures, and safely re-queue eligible jobs.'}
        </p>
      </div>

      {Object.keys(counts).length > 0 ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={status === ''}
            onClick={() => {
              setStatus('')
              setPage(1)
            }}
            className={
              status === ''
                ? 'rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground'
                : 'rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground hover:text-foreground'
            }
          >
            {zh ? '全部' : 'All'}
          </button>
          {Object.entries(counts).map(([k, v]) => {
            const active = status === k
            return (
              <button
                key={k}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setStatus(active ? '' : k)
                  setPage(1)
                }}
                className="rounded-full transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Badge variant={active ? 'default' : jobBadgeVariant(k)} className="cursor-pointer">
                  {translateStatus(k, locale)}: {v}
                </Badge>
              </button>
            )
          })}
        </div>
      ) : null}

      <DataTable
        columns={columns}
        rows={jobsQuery.data?.items ?? []}
        getRowId={r => r.id}
        total={jobsQuery.data?.total ?? 0}
        page={page}
        pageSize={25}
        onPageChange={setPage}
        searchValue={search}
        onSearchChange={next => {
          setSearch(next)
          setPage(1)
        }}
        searchPlaceholder={zh ? '搜索任务 ID 或账户 ID…' : 'Search job ID or account…'}
        isLoading={jobsQuery.isLoading}
        isFetching={jobsQuery.isFetching}
        onRowClick={row => setInspectJob(row)}
        toolbarExtra={
          <NativeSelect
            aria-label={zh ? '筛选任务状态' : 'Filter job status'}
            value={status}
            onChange={e => {
              setStatus(e.target.value)
              setPage(1)
            }}
            size="sm"
          >
            <option value="">{zh ? '全部状态' : 'All Statuses'}</option>
            <option value="queued">{zh ? '排队中' : 'Queued'}</option>
            <option value="processing">{zh ? '处理中' : 'Processing'}</option>
            <option value="succeeded">{zh ? '已成功' : 'Succeeded'}</option>
            <option value="failed">{zh ? '失败' : 'Failed'}</option>
            <option value="needs_review">{zh ? '待复核' : 'Needs Review'}</option>
            <option value="canceled">{zh ? '已取消' : 'Canceled'}</option>
          </NativeSelect>
        }
      />

      <Sheet open={Boolean(inspectJob)} onOpenChange={open => { if (!open) setInspectJob(null) }}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {inspectJob ? (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <span>{inspectJob.kind}</span>
                  <Badge variant={jobBadgeVariant(inspectJob.status)}>{translateStatus(inspectJob.status, locale)}</Badge>
                </SheetTitle>
                <SheetDescription className="flex items-center gap-1.5 font-mono text-xs">
                  <span className="truncate">{inspectJob.id}</span>
                  <CopyButton value={inspectJob.id} />
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted/40 p-3.5 ring-1 ring-foreground/8">
                  <div>
                    <div className="text-muted-foreground">{zh ? '账户 ID' : 'Account'}</div>
                    <div className="mt-0.5 flex items-center gap-1 font-mono text-foreground">
                      <span className="truncate">{inspectJob.accountId}</span>
                      <CopyButton value={inspectJob.accountId} />
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{zh ? '进度 / 消耗积分' : 'Progress / Units'}</div>
                    <div className="mt-0.5 font-medium tabular-nums text-foreground">
                      {inspectJob.step}/{inspectJob.total} · {inspectJob.units} {zh ? '积分' : 'cr'}
                    </div>
                  </div>
                  <div className="col-span-2">
                    <div className="text-muted-foreground">{zh ? '创建时间' : 'Created'}</div>
                    <div className="mt-0.5 tabular-nums text-foreground">{formatEpoch(inspectJob.createdAt, locale)}</div>
                  </div>
                </div>
                {inspectJob.issue ? (
                  <div className="rounded-xl bg-destructive/8 p-3.5 ring-1 ring-destructive/20">
                    <div className="font-semibold text-destructive-ink">{zh ? '异常与报错诊断' : 'Failure Diagnostic'}</div>
                    <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] text-destructive-ink">
                      {inspectJob.issue}
                    </pre>
                  </div>
                ) : null}
                {canWrite && (inspectJob.canRetry || inspectJob.canCancel) ? (
                  <div className="flex items-center gap-2 pt-2">
                    {inspectJob.canRetry ? (
                      <Button
                        type="button"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => void triggerAction(inspectJob, 'retry')}
                      >
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                        {zh ? '安全重试' : 'Re-queue Job'}
                      </Button>
                    ) : null}
                    {inspectJob.canCancel ? (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => void triggerAction(inspectJob, 'cancel')}
                      >
                        <XCircle className="size-3.5" aria-hidden="true" />
                        {zh ? '取消任务' : 'Cancel Job'}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>

      {confirmDialog}
    </div>
  )
}

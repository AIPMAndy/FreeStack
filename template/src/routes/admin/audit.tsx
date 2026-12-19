import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router'
import { ArrowUpRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAdminSession } from '../../admin/ui/context'
import { adminFetch, formatEpoch } from '../../admin/ui/api'
import { useAdminLocale } from '../../admin/ui/i18n'
import { CopyButton } from '../../components/patterns/CopyButton'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../components/ui/sheet'

export const Route = createFileRoute('/admin/audit')({
  component: AdminAuditPage,
})

interface AuditItem {
  id: string
  actor: string
  action: string
  targetType: string
  targetId: string
  detail: unknown
  created: number
}

function formatDetailJson(detail: unknown): string {
  if (typeof detail === 'string') {
    try {
      return JSON.stringify(JSON.parse(detail), null, 2)
    } catch {
      return detail
    }
  }
  return JSON.stringify(detail ?? {}, null, 2)
}

function AdminAuditPage() {
  const navigate = useNavigate()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const urlParams = new URLSearchParams(searchStr)
  const urlSearch = urlParams.get('search') ?? urlParams.get('targetId') ?? urlParams.get('actor') ?? ''

  const [page, setPage] = useState(1)
  const [search, setSearch] = useState(urlSearch)
  const [selected, setSelected] = useState<AuditItem | null>(null)

  useEffect(() => {
    setSearch(urlSearch)
    setPage(1)
  }, [urlSearch])

  const { session } = useAdminSession()

  const auditQuery = useQuery({
    queryKey: ['admin-audit', page, search, session.principal.actorId],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: AuditItem[]; total: number }>('/api/admin/audit', {
        query: { page, pageSize: 30, search: search || undefined },
      }),
  })

  function openTarget(item: AuditItem) {
    if (item.targetType === 'user' && item.targetId) {
      void navigate({ to: '/admin/users/$id', params: { id: item.targetId } })
      return
    }
    if (item.targetType === 'order' && item.targetId) {
      void navigate({ to: '/admin/orders', search: { order: item.targetId } })
      return
    }
    if (item.targetType === 'ticket' && item.targetId) {
      void navigate({ to: '/admin/tickets', search: { ticket: item.targetId } })
    }
  }

  function hasTargetLink(item: AuditItem) {
    return (item.targetType === 'user' || item.targetType === 'order' || item.targetType === 'ticket') && Boolean(item.targetId)
  }

  const columns: readonly DataTableColumn<AuditItem>[] = [
    {
      id: 'action',
      header: zh ? '操作与执行者' : 'Action',
      cell: row => (
        <div className="space-y-0.5">
          <Badge variant="secondary" className="font-mono text-[11px]">
            {row.action}
          </Badge>
          <div className="font-mono text-[11px] text-muted-foreground">{row.actor}</div>
        </div>
      ),
    },
    {
      id: 'target',
      header: zh ? '目标对象' : 'Target',
      cell: row => (
        <div className="flex items-center gap-1.5 font-mono text-xs text-foreground">
          <span className="text-muted-foreground">{row.targetType === 'user' ? (zh ? '用户' : 'user') : row.targetType === 'order' ? (zh ? '订单' : 'order') : row.targetType === 'ticket' ? (zh ? '工单' : 'ticket') : row.targetType}:</span>
          {hasTargetLink(row) ? (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation()
                openTarget(row)
              }}
              className="inline-flex items-center gap-0.5 text-primary-ink hover:underline"
            >
              <span>{row.targetId}</span>
              <ArrowUpRight className="size-3" aria-hidden="true" />
            </button>
          ) : (
            <span>{row.targetId}</span>
          )}
        </div>
      ),
    },
    {
      id: 'detail',
      header: zh ? '详情摘要' : 'Details',
      cell: row => (
        <pre className="max-w-md truncate font-mono text-[11px] text-muted-foreground">
          {typeof row.detail === 'string' ? row.detail : JSON.stringify(row.detail)}
        </pre>
      ),
    },
    {
      id: 'created',
      header: zh ? '时间' : 'Timestamp',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.created, locale),
    },
  ]

  const formattedJson = selected ? formatDetailJson(selected.detail) : ''

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
          {zh ? '不可篡改审计日志' : 'Audit Log'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {zh
            ? '受 SQLite 数据库触发器保护的只追加操作记录，点击任意行查看完整 JSON 载荷。'
            : 'Append-only immutable audit trail protected by SQLite database triggers. Click any row to inspect full JSON.'}
        </p>
      </div>

      <DataTable
        columns={columns}
        rows={auditQuery.data?.items ?? []}
        getRowId={r => r.id}
        total={auditQuery.data?.total ?? 0}
        page={page}
        pageSize={30}
        onPageChange={setPage}
        searchValue={search}
        onSearchChange={next => {
          setSearch(next)
          setPage(1)
        }}
        searchPlaceholder={zh ? '搜索执行者、动作、目标对象…' : 'Search actor, action, target…'}
        isLoading={auditQuery.isLoading}
        isFetching={auditQuery.isFetching}
        onRowClick={row => setSelected(row)}
      />

      <Sheet open={Boolean(selected)} onOpenChange={open => { if (!open) setSelected(null) }}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {selected ? (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2 font-mono text-sm">
                  <Badge variant="secondary">{selected.action}</Badge>
                </SheetTitle>
                <SheetDescription className="font-mono text-xs">
                  {selected.id} · {formatEpoch(selected.created, locale)}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted/40 p-3.5 ring-1 ring-foreground/8">
                  <div>
                    <div className="text-muted-foreground">{zh ? '执行者' : 'Actor'}</div>
                    <div className="mt-0.5 break-all font-mono text-foreground">{selected.actor}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{zh ? '目标' : 'Target'}</div>
                    <div className="mt-0.5 break-all font-mono text-foreground">
                      {selected.targetType}:{selected.targetId}
                    </div>
                  </div>
                </div>
                {hasTargetLink(selected) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => {
                      const target = selected
                      setSelected(null)
                      openTarget(target)
                    }}
                  >
                    {zh ? '打开目标对象' : 'Open Target Record'}
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </Button>
                ) : null}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-foreground">{zh ? '完整 JSON 载荷' : 'Full JSON Payload'}</span>
                    <CopyButton value={formattedJson} label={zh ? '复制 JSON' : 'Copy JSON'} size="sm" />
                  </div>
                  <pre className="max-h-[55vh] overflow-auto rounded-xl bg-muted/50 p-3.5 font-mono text-[11px] leading-relaxed text-foreground ring-1 ring-foreground/8">
                    {formattedJson}
                  </pre>
                </div>
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  )
}

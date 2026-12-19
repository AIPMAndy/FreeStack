import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AlertTriangle, ShieldOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { adminFetch, hasAdminCapability } from '../api'
import { useAdminSession } from '../context'
import { formatEpochPrecise } from '../format'
import { useAdminLocale } from '../i18n'
import { translateStatus } from '../labels'
import { CopyButton } from '../../../components/patterns/CopyButton'
import { DataTable, type DataTableColumn } from '../../../components/patterns/DataTable'
import { EmptyState } from '../../../components/patterns/EmptyState'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog'
import { Input } from '../../../components/ui/input'
import { NativeSelect } from '../../../components/ui/native-select'
import type { AuditLogItem, ExecutionRecordItem, ExecutionsListResponse } from './types'

type SubView = 'executions' | 'audit'

const EXECUTION_STATUSES = ['', 'completed', 'awaiting_approval', 'failed', 'unknown', 'pending'] as const
const EXECUTION_CHANNELS = ['', 'mcp', 'rest', 'web', 'cli', 'approval'] as const

function executionBadgeVariant(
  status: ExecutionRecordItem['status'],
): 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning' {
  if (status === 'completed') return 'success'
  if (status === 'awaiting_approval') return 'warning'
  if (status === 'failed' || status === 'unknown') return 'destructive'
  return 'outline'
}

function channelLabel(channel: string, zh: boolean): string {
  const map: Record<string, string> = {
    web: zh ? '后台网页' : 'Web UI',
    rest: 'REST API',
    mcp: 'MCP',
    cli: 'CLI',
    approval: zh ? '人工审批' : 'Approval',
  }
  return map[channel] ?? channel
}

function prettyJson(value: unknown): string {
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      return value
    }
  }
  return JSON.stringify(value ?? {}, null, 2)
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

export function AuditTab() {
  const { session } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'
  const navigate = useNavigate()
  const canReadAudit = hasAdminCapability(session, 'admin.audit.read')
  const [subView, setSubView] = useState<SubView>('executions')
  const [execPage, setExecPage] = useState(1)
  const [requestIdFilter, setRequestIdFilter] = useState('')
  const [operationFilter, setOperationFilter] = useState('')
  // 300ms debounce on text filters prevents request storms on each keystroke.
  const debouncedRequestId = useDebouncedValue(requestIdFilter, 300)
  const debouncedOperation = useDebouncedValue(operationFilter, 300)
  const [statusFilter, setStatusFilter] = useState<string>('')
  const [channelFilter, setChannelFilter] = useState<string>('')

  const [auditPage, setAuditPage] = useState(1)
  const [auditSearch, setAuditSearch] = useState('')

  const [inspectExec, setInspectExec] = useState<ExecutionRecordItem | null>(null)
  const [inspectAudit, setInspectAudit] = useState<AuditLogItem | null>(null)

  const executionsQuery = useQuery({
    queryKey: ['owner-admin-executions', execPage, debouncedRequestId, debouncedOperation, statusFilter, channelFilter],
    placeholderData: keepPreviousData,
    enabled: canReadAudit && subView === 'executions',
    queryFn: () =>
      adminFetch<ExecutionsListResponse>('/api/owner/executions', {
        query: {
          page: execPage,
          pageSize: 25,
          requestId: debouncedRequestId.trim() || undefined,
          operationId: debouncedOperation.trim() || undefined,
          status: statusFilter || undefined,
          channel: channelFilter || undefined,
        },
      }),
  })

  const auditQuery = useQuery({
    queryKey: ['owner-admin-audit-trail', auditPage, auditSearch],
    placeholderData: keepPreviousData,
    enabled: canReadAudit && subView === 'audit',
    queryFn: () =>
      adminFetch<{ items: AuditLogItem[]; total: number }>('/api/admin/audit', {
        query: {
          page: auditPage,
          pageSize: 25,
          search: auditSearch.trim() || undefined,
        },
      }),
  })

  if (!canReadAudit) {
    return (
      <EmptyState
        icon={ShieldOff}
        title={zh ? '审计与执行账本访问受限' : 'Audit & Execution Ledger Restricted'}
        description={
          zh
            ? '当前账号未持有 admin.audit.read 权限。请联系站主授予权限后查看执行追踪与不可篡改审计记录。'
            : 'Your account does not hold the admin.audit.read capability. Contact the site owner to inspect execution traces and immutable audit records.'
        }
      />
    )
  }

  const hasUnknownRows = (executionsQuery.data?.items ?? []).some(row => row.status === 'unknown')

  const executionColumns: readonly DataTableColumn<ExecutionRecordItem>[] = [
    {
      id: 'request',
      header: 'Request-Id',
      cell: row => (
        <div className="flex items-center gap-1 font-mono text-[11px]">
          <span className="max-w-[140px] truncate text-foreground" title={row.id}>
            {row.id}
          </span>
          <CopyButton value={row.id} label={`${t('common.copy')} Request-Id`} size="icon" />
        </div>
      ),
    },
    {
      id: 'operation',
      header: zh ? '操作' : 'Operation',
      cell: row => (
        <div className="space-y-0.5">
          <div className="font-mono text-xs font-medium text-foreground">{row.operationId}</div>
          <div className="font-mono text-[11px] text-muted-foreground">
            {row.agentName ?? row.actorId}
            {row.targetId ? ` → ${row.targetId}` : ''}
          </div>
        </div>
      ),
    },
    {
      id: 'channel',
      header: zh ? '渠道' : 'Channel',
      cell: row => (
        <Badge variant="outline" className="text-[10px]">
          {channelLabel(row.channel, zh)}
        </Badge>
      ),
    },
    {
      id: 'status',
      header: zh ? '状态' : 'Status',
      cell: row => (
        <div className="flex items-center gap-1.5">
          <Badge variant={executionBadgeVariant(row.status)} className="text-[10px]">
            {translateStatus(row.status, locale)}
          </Badge>
          {row.httpStatus ? (
            <span className="font-mono text-[10px] text-muted-foreground tabular-nums">{row.httpStatus}</span>
          ) : null}
        </div>
      ),
    },
    {
      id: 'createdAt',
      header: zh ? '时间' : 'Timestamp',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpochPrecise(row.createdAt, locale),
    },
  ]

  const auditColumns: readonly DataTableColumn<AuditLogItem>[] = [
    {
      id: 'action',
      header: zh ? '动作 / 执行者' : 'Action',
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
        <div className="font-mono text-xs text-foreground">
          <span className="text-muted-foreground">{row.targetType}:</span> {row.targetId}
        </div>
      ),
    },
    {
      id: 'detail',
      header: zh ? '详情（点击行查看完整 JSON）' : 'Details',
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
      cell: row => formatEpochPrecise(row.created, locale),
    },
  ]

  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg bg-muted p-1 ring-1 ring-foreground/8">
        <Button
          type="button"
          size="sm"
          variant={subView === 'executions' ? 'default' : 'ghost'}
          className="h-8 text-xs"
          aria-pressed={subView === 'executions'}
          onClick={() => setSubView('executions')}
        >
          {zh ? '幂等执行记录' : 'Idempotent Executions'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={subView === 'audit' ? 'default' : 'ghost'}
          className="h-8 text-xs"
          aria-pressed={subView === 'audit'}
          onClick={() => setSubView('audit')}
        >
          {zh ? '不可篡改审计日志' : 'Immutable Audit Log'}
        </Button>
      </div>

      {subView === 'executions' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
            <Input
              value={requestIdFilter}
              onChange={e => {
                setRequestIdFilter(e.target.value)
                setExecPage(1)
              }}
              placeholder={zh ? '按精确 Request-Id 筛选…' : 'Filter exact Request-Id…'}
              aria-label={zh ? '按 Request-Id 筛选' : 'Filter by Request-Id'}
              className="font-mono text-xs"
            />
            <Input
              value={operationFilter}
              onChange={e => {
                setOperationFilter(e.target.value)
                setExecPage(1)
              }}
              placeholder={zh ? '操作编码（如 users.ban）' : 'Operation (e.g. users.ban)'}
              aria-label={zh ? '按操作编码筛选' : 'Filter by operation'}
              className="font-mono text-xs"
            />
            <NativeSelect
              aria-label={zh ? '按执行状态筛选' : 'Filter by status'}
              value={statusFilter}
              onChange={e => {
                setStatusFilter(e.target.value)
                setExecPage(1)
              }}
              size="sm"
            >
              {EXECUTION_STATUSES.map(st => (
                <option key={st || 'all'} value={st}>
                  {st ? `${zh ? '状态：' : 'Status: '}${translateStatus(st, locale)}` : (zh ? '全部状态' : 'All Statuses')}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect
              aria-label={zh ? '按调用渠道筛选' : 'Filter by channel'}
              value={channelFilter}
              onChange={e => {
                setChannelFilter(e.target.value)
                setExecPage(1)
              }}
              size="sm"
            >
              {EXECUTION_CHANNELS.map(ch => (
                <option key={ch || 'all'} value={ch}>
                  {ch ? `${zh ? '渠道：' : 'Channel: '}${channelLabel(ch, zh)}` : (zh ? '全部渠道' : 'All Channels')}
                </option>
              ))}
            </NativeSelect>
          </div>

          {hasUnknownRows ? (
            <div className="flex items-start gap-2.5 rounded-xl bg-warning/10 p-3 text-xs text-warning-ink ring-1 ring-inset ring-warning/30">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                {zh ? (
                  <>
                    部分执行记录处于 <code className="font-mono font-semibold">unknown</code> 状态，其{' '}
                    <code className="font-mono">Idempotency-Key</code>{' '}
                    已被锁定以防意外重复扣费或重复写入。请先核实上游与账本真实状态，确认后再决定是否使用全新幂等键重试。
                  </>
                ) : (
                  <>
                    One or more executions ended in <code className="font-mono font-semibold">unknown</code> state. Their{' '}
                    <code className="font-mono">Idempotency-Key</code> is locked to prevent accidental duplicate execution—verify upstream/ledger state before retrying with a fresh key.
                  </>
                )}
              </span>
            </div>
          ) : null}

          <DataTable
            columns={executionColumns}
            rows={executionsQuery.data?.items ?? []}
            getRowId={row => row.id}
            total={executionsQuery.data?.total ?? 0}
            page={execPage}
            pageSize={25}
            onPageChange={setExecPage}
            isLoading={executionsQuery.isLoading}
            isFetching={executionsQuery.isFetching}
            onRowClick={row => setInspectExec(row)}
          />
        </div>
      ) : (
        <DataTable
          columns={auditColumns}
          rows={auditQuery.data?.items ?? []}
          getRowId={row => row.id}
          total={auditQuery.data?.total ?? 0}
          page={auditPage}
          pageSize={25}
          onPageChange={setAuditPage}
          searchValue={auditSearch}
          onSearchChange={next => {
            setAuditSearch(next)
            setAuditPage(1)
          }}
          searchPlaceholder={zh ? '搜索执行者（如 agent:）、动作、目标对象…' : 'Search actor (e.g. agent:), action, target…'}
          isLoading={auditQuery.isLoading}
          isFetching={auditQuery.isFetching}
          onRowClick={row => setInspectAudit(row)}
        />
      )}

      {/* Execution Detail Modal */}
      <Dialog open={Boolean(inspectExec)} onOpenChange={open => { if (!open) setInspectExec(null) }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm">{inspectExec?.operationId}</DialogTitle>
            <DialogDescription className="font-mono text-xs">{inspectExec?.id}</DialogDescription>
          </DialogHeader>
          {inspectExec ? (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={executionBadgeVariant(inspectExec.status)}>{translateStatus(inspectExec.status, locale)}</Badge>
                <Badge variant="outline">{channelLabel(inspectExec.channel, zh)}</Badge>
                {inspectExec.httpStatus ? <Badge variant="secondary">HTTP {inspectExec.httpStatus}</Badge> : null}
              </div>
              <dl className="grid grid-cols-1 gap-2 rounded-xl bg-muted/40 p-3 sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">{zh ? '执行者' : 'Actor'}</dt>
                  <dd className="font-mono">{inspectExec.agentName ?? inspectExec.actorId}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{zh ? '目标 ID' : 'Target ID'}</dt>
                  <dd className="break-all font-mono">{inspectExec.targetId || '—'}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{zh ? '开始时间' : 'Created'}</dt>
                  <dd className="tabular-nums">{formatEpochPrecise(inspectExec.createdAt, locale)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{zh ? '完成时间' : 'Completed'}</dt>
                  <dd className="tabular-nums">{inspectExec.completedAt ? formatEpochPrecise(inspectExec.completedAt, locale) : '—'}</dd>
                </div>
              </dl>
              {inspectExec.approvalId ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const approvalId = inspectExec.approvalId!
                    setInspectExec(null)
                    void navigate({ to: '/admin/agents', search: () => ({ tab: 'approvals', proposal: approvalId }) })
                  }}
                >
                  {zh ? '查看关联审批提案 →' : 'Open Linked Approval Proposal →'}
                </Button>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setInspectExec(null)}>{t('common.close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Audit Detail Modal */}
      <Dialog open={Boolean(inspectAudit)} onOpenChange={open => { if (!open) setInspectAudit(null) }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm">{inspectAudit?.action}</DialogTitle>
            <DialogDescription className="font-mono text-xs">
              {inspectAudit ? `${inspectAudit.targetType}:${inspectAudit.targetId} · ${formatEpochPrecise(inspectAudit.created, locale)}` : ''}
            </DialogDescription>
          </DialogHeader>
          {inspectAudit ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">{zh ? '执行者' : 'Actor'}: <code className="font-mono text-foreground">{inspectAudit.actor}</code></span>
                <CopyButton value={prettyJson(inspectAudit.detail)} size="sm" label={zh ? '复制 JSON' : 'Copy JSON'} />
              </div>
              <pre className="max-h-[50vh] overflow-auto rounded-xl bg-muted/50 p-3.5 font-mono text-[11px] leading-relaxed text-foreground ring-1 ring-foreground/8">
                {prettyJson(inspectAudit.detail)}
              </pre>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setInspectAudit(null)}>{t('common.close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

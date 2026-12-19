import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { ArrowUpRight, Mail, Send } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, formatEpoch, formatMoney, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { UserCell } from '../../components/patterns/UserCell'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { NativeSelect } from '../../components/ui/native-select'
import { Skeleton } from '../../components/ui/skeleton'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../../components/ui/sheet'
import { Textarea } from '../../components/ui/textarea'

export const Route = createFileRoute('/admin/tickets')({
  validateSearch: (search: Record<string, unknown>): { ticket?: string; id?: string; search?: string } => ({
    ticket: typeof search.ticket === 'string' && search.ticket ? search.ticket : undefined,
    id: typeof search.id === 'string' && search.id ? search.id : undefined,
    search: typeof search.search === 'string' && search.search ? search.search : undefined,
  }),
  component: AdminTicketsPage,
})

interface TicketSummary {
  readonly id: string
  readonly userId: string | null
  readonly accountId?: string | null
  readonly subject: string
  readonly category: string
  readonly priority: 'low' | 'normal' | 'high' | 'urgent'
  readonly status: 'open' | 'pending' | 'resolved' | 'closed'
  readonly locale: string
  readonly hasReplyEmail: boolean
  readonly messageCount: number
  readonly updatedAt: number
}

interface TicketMessage {
  readonly id: string
  readonly senderRole: 'user' | 'admin' | 'system'
  readonly senderId: string | null
  readonly body: string
  readonly emailNotified: boolean
  readonly createdAt: number
}

interface CustomerAssetsSummary {
  readonly accounts?: Array<{ readonly balance?: number }>
  readonly subscriptions?: Array<{ readonly subscriptionStatus?: string; readonly status?: string }>
  readonly recentOrders?: Array<{
    readonly id?: string
    readonly sku?: string
    readonly minorAmount?: number
    readonly minor_amount?: number
    readonly currency?: string
    readonly status?: string
  }>
  readonly ticketCount?: number
}

function ticketStatusLabel(status: string, zh: boolean): string {
  const map: Record<string, string> = {
    open: zh ? '待处理' : 'Open',
    pending: zh ? '待用户回复' : 'Pending',
    resolved: zh ? '已解决' : 'Resolved',
    closed: zh ? '已关闭' : 'Closed',
  }
  return map[status] ?? status
}

function ticketPriorityLabel(priority: string, zh: boolean): string {
  const map: Record<string, string> = {
    low: zh ? '低优先级' : 'Low',
    normal: zh ? '普通' : 'Normal',
    high: zh ? '高优先级' : 'High',
    urgent: zh ? '紧急' : 'Urgent',
  }
  return map[priority] ?? priority
}

function ticketCategoryLabel(category: string, zh: boolean): string {
  if (!zh) return category
  const map: Record<string, string> = {
    billing: '账单与退款',
    credits: '积分问题',
    technical: '技术故障',
    account: '账号问题',
    refund: '退款申请',
    general: '一般咨询',
  }
  return map[category] ?? category
}

function ticketStatusVariant(status: TicketSummary['status']): 'warning' | 'info' | 'success' | 'secondary' {
  if (status === 'open') return 'warning'
  if (status === 'pending') return 'info'
  if (status === 'resolved') return 'success'
  return 'secondary'
}

function AdminTicketsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { session, refreshSession } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'
  const canReply = hasAdminCapability(session, 'admin.tickets.reply')
  const canUpdateStatus = hasAdminCapability(session, 'admin.tickets.write')
  const canReadUsers = hasAdminCapability(session, 'admin.users.read')

  const { ticket: urlTicketParam = '', id: legacyId = '', search: urlSearch = '' } = Route.useSearch()
  const selectedTicketId = urlTicketParam || legacyId || null

  const [page, setPage] = useState(1)
  const [search, setSearch] = useState(urlSearch)
  const [status, setStatus] = useState('')
  const [replyBody, setReplyBody] = useState('')
  const [nextStatus, setNextStatus] = useState<'open' | 'pending' | 'resolved' | 'closed'>('pending')
  const [sendEmail, setSendEmail] = useState(true)

  function openTicket(ticketId: string) {
    void navigate({
      to: '/admin/tickets',
      search: prev => ({ ...prev, ticket: ticketId }),
      resetScroll: false,
    })
  }

  function closeTicket() {
    setReplyBody('')
    void navigate({
      to: '/admin/tickets',
      search: prev => {
        return { ...prev, ticket: undefined, id: undefined }
      },
      replace: true,
      resetScroll: false,
    })
  }

  useEffect(() => {
    setSearch(urlSearch)
  }, [urlSearch])

  const listQuery = useQuery({
    queryKey: ['admin-tickets', page, search, status],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: TicketSummary[]; total: number }>('/api/admin/tickets', {
        query: { page, pageSize: 20, search: search || undefined, status: status || undefined },
      }),
  })

  const detailQuery = useQuery({
    queryKey: ['admin-ticket-detail', selectedTicketId],
    enabled: Boolean(selectedTicketId),
    queryFn: () =>
      adminFetch<{ ticket: TicketSummary; messages: TicketMessage[] }>(
        `/api/admin/tickets/${encodeURIComponent(selectedTicketId!)}`,
      ),
  })

  const activeTicket = detailQuery.data?.ticket
  const activeTicketUserId = activeTicket?.userId ?? null

  // Customer assets snapshot from user 360 endpoint (only when principal holds admin.users.read)
  const assetsQuery = useQuery({
    queryKey: ['admin-ticket-customer-assets', activeTicketUserId],
    enabled: Boolean(activeTicketUserId) && canReadUsers,
    queryFn: () =>
      adminFetch<CustomerAssetsSummary>(`/api/admin/users/${encodeURIComponent(activeTicketUserId!)}`),
  })

  const activeTicketId = activeTicket?.id
  const activeTicketStatus = activeTicket?.status

  useEffect(() => {
    if (activeTicketId && activeTicketStatus) {
      setNextStatus(activeTicketStatus === 'open' ? 'pending' : activeTicketStatus)
    }
  }, [activeTicketId, activeTicketStatus])

  const replyMutation = useMutation({
    mutationFn: () =>
      adminFetch<{ emailNotified: boolean }>(`/api/admin/tickets/${encodeURIComponent(selectedTicketId!)}/reply`, {
        method: 'POST',
        body: { body: replyBody.trim(), status: nextStatus, sendEmail },
      }),
    onSuccess: async res => {
      toast.success(
        res.emailNotified
          ? zh
            ? '回复已保存，通知邮件已成功投递'
            : 'Reply sent & email delivered'
          : zh
            ? '回复已保存至站内信收件箱'
            : 'Reply saved (in-app inbox)',
      )
      setReplyBody('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-tickets'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-ticket-detail', selectedTicketId] }),
        refreshSession(),
      ])
    },
    onError: err => toast.error(err.message),
  })

  const statusMutation = useMutation({
    mutationFn: (payload: { status: TicketSummary['status']; priority?: TicketSummary['priority'] }) =>
      adminFetch(`/api/admin/tickets/${encodeURIComponent(selectedTicketId!)}/status`, {
        method: 'PATCH',
        body: payload,
      }),
    onSuccess: async () => {
      toast.success(zh ? '工单状态已更新' : 'Ticket status updated')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-tickets'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-ticket-detail', selectedTicketId] }),
        refreshSession(),
      ])
    },
    onError: err => toast.error(err.message),
  })

  const columns: readonly DataTableColumn<TicketSummary>[] = [
    {
      id: 'subject',
      header: zh ? '工单主题' : 'Subject',
      cell: row => (
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground">{row.subject}</div>
          <div className="text-xs text-muted-foreground">
            {ticketCategoryLabel(row.category, zh)} · {row.messageCount} {zh ? '条消息' : 'msgs'} · {row.locale.toUpperCase()}
          </div>
        </div>
      ),
    },
    {
      id: 'customer',
      header: zh ? '提单用户' : 'Customer',
      cell: row => (
        <UserCell
          userId={row.userId}
          onOpen={uid => void navigate({ to: '/admin/users/$id', params: { id: uid } })}
        />
      ),
    },
    {
      id: 'priority',
      header: zh ? '优先级' : 'Priority',
      cell: row => (
        <Badge
          variant={
            row.priority === 'urgent' || row.priority === 'high'
              ? 'destructive'
              : row.priority === 'normal'
                ? 'secondary'
                : 'outline'
          }
        >
          {ticketPriorityLabel(row.priority, zh)}
        </Badge>
      ),
    },
    {
      id: 'status',
      header: zh ? '状态' : 'Status',
      cell: row => <Badge variant={ticketStatusVariant(row.status)}>{ticketStatusLabel(row.status, zh)}</Badge>,
    },
    {
      id: 'updated',
      header: zh ? '更新时间' : 'Updated',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.updatedAt, locale),
    },
  ]

  const totalCredits = (assetsQuery.data?.accounts ?? []).reduce((sum, a) => sum + Number(a.balance ?? 0), 0)
  const activeSubs = (assetsQuery.data?.subscriptions ?? []).filter(
    s => (s.subscriptionStatus ?? s.status) === 'active',
  ).length

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('tickets.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('tickets.subtitle')}</p>
        </div>
        <div className="inline-flex flex-wrap rounded-[var(--radius-button)] bg-muted p-0.5 ring-1 ring-foreground/8">
          {(['', 'open', 'pending', 'resolved', 'closed'] as const).map(tab => (
            <button
              key={tab || 'all'}
              type="button"
              aria-pressed={status === tab}
              onClick={() => {
                setStatus(tab)
                setPage(1)
              }}
              className={
                status === tab
                  ? 'rounded-[calc(var(--radius-button)-2px)] bg-card px-2.5 py-1.5 text-xs font-semibold text-foreground shadow-2xs'
                  : 'rounded-[calc(var(--radius-button)-2px)] px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground'
              }
            >
              {tab === '' ? t('common.all') : ticketStatusLabel(tab, zh)}
            </button>
          ))}
        </div>
      </div>

      <DataTable
        columns={columns}
        rows={listQuery.data?.items ?? []}
        getRowId={r => r.id}
        total={listQuery.data?.total ?? 0}
        page={page}
        pageSize={20}
        onPageChange={setPage}
        searchValue={search}
        onSearchChange={next => {
          setSearch(next)
          setPage(1)
        }}
        searchPlaceholder={zh ? '搜索主题或用户 ID…' : 'Search subject or user ID…'}
        isLoading={listQuery.isLoading}
        isFetching={listQuery.isFetching}
        error={listQuery.error}
        onRetry={() => void listQuery.refetch()}
        onRowClick={row => openTicket(row.id)}
      />

      <Sheet open={Boolean(selectedTicketId)} onOpenChange={open => { if (!open) closeTicket() }}>
        <SheetContent side="right" className="w-[min(36rem,94vw)] gap-3 overflow-hidden">
          <SheetHeader className="shrink-0">
            <SheetTitle className="line-clamp-2 pr-8">{activeTicket?.subject ?? (zh ? '工单会话' : 'Ticket Conversation')}</SheetTitle>
            <SheetDescription className="font-mono text-xs">
              {activeTicket ? `${ticketCategoryLabel(activeTicket.category, zh)} · ${activeTicket.locale.toUpperCase()} · ${activeTicket.id.slice(0, 12)}` : ''}
            </SheetDescription>
          </SheetHeader>

          {activeTicket ? (
            <div className="shrink-0 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] bg-muted/40 px-3 py-2.5 ring-1 ring-foreground/8">
                <UserCell
                  userId={activeTicket.userId}
                  onOpen={uid => {
                    closeTicket()
                    void navigate({ to: '/admin/users/$id', params: { id: uid } })
                  }}
                />
                {canUpdateStatus ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <NativeSelect
                      size="sm"
                      aria-label={zh ? '更新工单状态' : 'Update ticket status'}
                      wrapperClassName="w-32"
                      value={activeTicket.status}
                      disabled={statusMutation.isPending}
                      onChange={e =>
                        statusMutation.mutate({
                          status: e.target.value as TicketSummary['status'],
                          priority: activeTicket.priority,
                        })
                      }
                    >
                      <option value="open">{ticketStatusLabel('open', zh)}</option>
                      <option value="pending">{ticketStatusLabel('pending', zh)}</option>
                      <option value="resolved">{ticketStatusLabel('resolved', zh)}</option>
                      <option value="closed">{ticketStatusLabel('closed', zh)}</option>
                    </NativeSelect>
                    <NativeSelect
                      size="sm"
                      aria-label={zh ? '更新工单优先级' : 'Update ticket priority'}
                      wrapperClassName="w-28"
                      value={activeTicket.priority}
                      disabled={statusMutation.isPending}
                      onChange={e =>
                        statusMutation.mutate({
                          status: activeTicket.status,
                          priority: e.target.value as TicketSummary['priority'],
                        })
                      }
                    >
                      <option value="low">{ticketPriorityLabel('low', zh)}</option>
                      <option value="normal">{ticketPriorityLabel('normal', zh)}</option>
                      <option value="high">{ticketPriorityLabel('high', zh)}</option>
                      <option value="urgent">{ticketPriorityLabel('urgent', zh)}</option>
                    </NativeSelect>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <Badge variant={ticketStatusVariant(activeTicket.status)}>{ticketStatusLabel(activeTicket.status, zh)}</Badge>
                    <Badge variant="outline">{ticketPriorityLabel(activeTicket.priority, zh)}</Badge>
                  </div>
                )}
              </div>

              {/* Customer Assets Mini-Card */}
              {activeTicketUserId && canReadUsers ? (
                <div className="rounded-[var(--radius-card)] bg-card p-3 ring-1 ring-foreground/8">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">{zh ? '客户资产速览' : 'Customer Assets'}</span>
                    <button
                      type="button"
                      onClick={() => {
                        const uid = activeTicketUserId
                        closeTicket()
                        void navigate({ to: '/admin/users/$id', params: { id: uid } })
                      }}
                      className="inline-flex items-center gap-0.5 text-xs font-medium text-primary-ink hover:underline"
                    >
                      {zh ? '完整档案' : 'Full profile'}
                      <ArrowUpRight className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                  {assetsQuery.isLoading ? (
                    <Skeleton className="h-12 rounded-lg" />
                  ) : (
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-lg bg-muted/40 px-2 py-1.5">
                        <div className="font-display text-sm font-semibold tabular-nums text-foreground">{totalCredits.toLocaleString()}</div>
                        <div className="text-[10px] text-muted-foreground">{zh ? '可用积分' : 'Credits'}</div>
                      </div>
                      <div className="rounded-lg bg-muted/40 px-2 py-1.5">
                        <div className="font-display text-sm font-semibold tabular-nums text-foreground">
                          {activeSubs}/{assetsQuery.data?.subscriptions?.length ?? 0}
                        </div>
                        <div className="text-[10px] text-muted-foreground">{zh ? '有效/总订阅' : 'Active/Total subs'}</div>
                      </div>
                      <div className="rounded-lg bg-muted/40 px-2 py-1.5">
                        <div className="font-display text-sm font-semibold tabular-nums text-foreground">
                          {assetsQuery.data?.ticketCount ?? activeTicket.messageCount}
                        </div>
                        <div className="text-[10px] text-muted-foreground">{zh ? '历史工单' : 'Tickets'}</div>
                      </div>
                    </div>
                  )}
                  {assetsQuery.data?.recentOrders?.length ? (
                    <div className="mt-2 truncate text-[11px] text-muted-foreground">
                      {zh ? '最近订单：' : 'Recent orders: '}
                      {assetsQuery.data.recentOrders.slice(0, 2).map(o => {
                        const amount = o.minorAmount ?? o.minor_amount
                        return `${o.sku ?? ''} ${typeof amount === 'number' && o.currency ? formatMoney(amount, o.currency, locale) : ''}`.trim()
                      }).join(' · ')}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto py-2">
            {detailQuery.isLoading ? <Skeleton className="h-40 rounded-xl" /> : null}
            {!detailQuery.isLoading && (detailQuery.data?.messages.length ?? 0) === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">{zh ? '暂无会话消息' : 'No messages in this ticket yet.'}</p>
            ) : null}
            {(detailQuery.data?.messages ?? []).map(msg => (
              <div
                key={msg.id}
                className={
                  msg.senderRole === 'admin'
                    ? 'ml-6 rounded-xl bg-info/10 p-3 text-xs ring-1 ring-info/25'
                    : 'mr-6 rounded-xl bg-muted/60 p-3 text-xs ring-1 ring-foreground/8'
                }
              >
                <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
                  <span className="font-semibold text-foreground">
                    {msg.senderRole === 'admin' ? (zh ? '客服团队' : 'Support') : msg.senderRole === 'user' ? (zh ? '客户' : 'Customer') : (zh ? '系统' : 'System')}
                  </span>
                  <span className="flex items-center gap-2 tabular-nums">
                    {msg.emailNotified ? (
                      <span className="inline-flex items-center gap-0.5 text-success-ink" title={zh ? '邮件通知已投递' : 'Email notification delivered'}>
                        <Mail className="size-3" aria-hidden="true" />
                        {zh ? '已发邮件' : 'Emailed'}
                      </span>
                    ) : null}
                    {formatEpoch(msg.createdAt, locale)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap leading-relaxed text-foreground">{msg.body}</p>
              </div>
            ))}
          </div>

          {canReply && activeTicket ? (
            <div className="shrink-0 space-y-2.5 border-t border-border/80 bg-popover/95 pt-3">
              <Textarea
                value={replyBody}
                onChange={e => setReplyBody(e.target.value)}
                onKeyDown={e => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && replyBody.trim().length >= 2 && !replyMutation.isPending) {
                    e.preventDefault()
                    replyMutation.mutate()
                  }
                }}
                rows={3}
                placeholder={zh ? '输入回复内容…（⌘/Ctrl + Enter 快速发送）' : 'Write a helpful response… (⌘Enter to send)'}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <NativeSelect
                    size="sm"
                    aria-label={zh ? '回复后工单状态' : 'Next status after reply'}
                    wrapperClassName="w-32"
                    value={nextStatus}
                    onChange={e => setNextStatus(e.target.value as typeof nextStatus)}
                  >
                    <option value="pending">{ticketStatusLabel('pending', zh)}</option>
                    <option value="resolved">{ticketStatusLabel('resolved', zh)}</option>
                    <option value="closed">{ticketStatusLabel('closed', zh)}</option>
                    <option value="open">{ticketStatusLabel('open', zh)}</option>
                  </NativeSelect>
                  {activeTicket.hasReplyEmail ? (
                    <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={sendEmail}
                        onChange={e => setSendEmail(e.target.checked)}
                        className="size-3.5 rounded accent-primary"
                      />
                      {zh ? '同时发送邮件通知' : 'Notify via email'}
                    </label>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="sm"
                  className="gap-1.5 max-sm:min-h-11"
                  disabled={replyBody.trim().length < 2 || replyMutation.isPending}
                  onClick={() => replyMutation.mutate()}
                >
                  <Send className="size-3.5" aria-hidden="true" />
                  {zh ? '发送回复' : 'Send Reply'}
                </Button>
              </div>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  )
}

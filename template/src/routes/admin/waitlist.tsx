import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Download, Eye, EyeOff } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { adminFetch, formatEpoch, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { CopyButton } from '../../components/patterns/CopyButton'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'

export const Route = createFileRoute('/admin/waitlist')({
  component: AdminWaitlistPage,
})

interface WaitlistItem {
  email: string
  emailHash: string
  source: string
  locale: string
  createdAt: number
}

function AdminWaitlistPage() {
  const { session } = useAdminSession()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const canExport = hasAdminCapability(session, 'admin.waitlist.export')

  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [source, setSource] = useState('')
  const [revealEmail, setRevealEmail] = useState(false)

  const sourcesQuery = useQuery({
    queryKey: ['admin-waitlist-sources'],
    queryFn: () => adminFetch<{ sources: Array<{ source: string; count: number }> }>('/api/admin/waitlist/sources'),
  })

  const listQuery = useQuery({
    queryKey: ['admin-waitlist', page, search, source, revealEmail, session.principal.actorId],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<{ items: WaitlistItem[]; total: number }>('/api/admin/waitlist', {
        query: {
          page,
          pageSize: 25,
          search: search || undefined,
          source: source || undefined,
          revealEmail: canExport && revealEmail ? true : undefined,
        },
      }),
  })

  const sources = sourcesQuery.data?.sources ?? []
  const totalLeads = sources.reduce((sum, s) => sum + s.count, 0)

  const columns: readonly DataTableColumn<WaitlistItem>[] = [
    {
      id: 'email',
      header: revealEmail ? (zh ? '邮箱（已审计明文）' : 'Email (Revealed)') : (zh ? '邮箱（脱敏）' : 'Email (Masked)'),
      cell: row => (
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-xs text-foreground">{row.email}</span>
          {revealEmail && !row.email.includes('*') ? <CopyButton value={row.email} /> : null}
        </div>
      ),
    },
    {
      id: 'source',
      header: zh ? '来源渠道' : 'Source',
      cell: row => <Badge variant="secondary">{row.source === 'direct' || !row.source ? (zh ? '直接访问' : 'Direct') : row.source}</Badge>,
    },
    {
      id: 'locale',
      header: zh ? '语言' : 'Locale',
      cell: row => <Badge variant="outline">{row.locale}</Badge>,
    },
    {
      id: 'created',
      header: zh ? '加入时间' : 'Joined',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.createdAt, locale),
    },
  ]

  const exportMutation = useMutation({
    mutationFn: () =>
      adminFetch<{ filename: string; csv: string; count: number; total: number; truncated: boolean }>(
        '/api/admin/waitlist/export',
        {
          method: 'POST',
          body: {
            ...(source ? { source } : {}),
            ...(search.trim() ? { search: search.trim() } : {}),
          },
        },
      ),
    onSuccess: data => {
      const blob = new Blob([data.csv], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = data.filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      if (data.truncated) {
        toast.warning(zh ? `已导出前 ${data.count} 条（共 ${data.total} 条，已达导出上限）` : `Exported first ${data.count} of ${data.total} leads (export cap reached)`)
      } else {
        toast.success(zh ? `已导出 ${data.count} 条线索` : `Exported ${data.count} leads`)
      }
    },
    onError: error => {
      toast.error(error instanceof Error ? error.message : zh ? '导出失败' : 'Export failed')
    },
  })

  function handleExportCsv() {
    exportMutation.mutate()
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {zh ? '候补名单线索' : 'Waitlist Leads'}
          </h1>
          <p className="text-sm text-muted-foreground">
            {zh
              ? '追踪各渠道线索来源分布，并导出防公式注入的安全 CSV 名单。'
              : 'Track acquisition sources and export formula-safe CSV lists.'}
          </p>
        </div>
        {canExport ? (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant={revealEmail ? 'secondary' : 'outline'}
              size="sm"
              className="gap-1.5"
              onClick={() => setRevealEmail(prev => !prev)}
            >
              {revealEmail ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
              {revealEmail ? (zh ? '隐藏明文' : 'Mask Emails') : (zh ? '审计查看明文' : 'Reveal Emails')}
            </Button>
            <Button type="button" variant="outline" size="sm" className="gap-1.5" disabled={exportMutation.isPending} onClick={handleExportCsv}>
              <Download className="size-3.5" aria-hidden="true" />
              {zh ? '导出 CSV' : 'Export CSV'}
            </Button>
          </div>
        ) : null}
      </div>

      {revealEmail ? (
        <div className="rounded-[var(--radius-card)] bg-warning/10 px-3.5 py-2.5 text-xs text-warning-ink ring-1 ring-warning/25">
          {zh ? '当前正在查看邮箱明文（敏感个人信息）。请勿在公共屏幕展示；导出 CSV 将记录到审计日志。' : 'Plaintext email mode is active (sensitive PII). CSV exports are written to the audit log.'}
        </div>
      ) : null}

      {sources.length > 0 ? (
        <div className="space-y-2.5 rounded-2xl bg-card p-4 ring-1 ring-foreground/8">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              aria-pressed={source === ''}
              onClick={() => {
                setSource('')
                setPage(1)
              }}
              className={
                source === ''
                  ? 'rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground'
                  : 'rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground hover:text-foreground'
              }
            >
              {zh ? `全部来源 (${totalLeads})` : `All Sources (${totalLeads})`}
            </button>
            {sources.map(s => {
              const pct = totalLeads > 0 ? Math.round((s.count / totalLeads) * 100) : 0
              return (
                <button
                  key={s.source}
                  type="button"
                  aria-pressed={source === s.source}
                  onClick={() => {
                    setSource(s.source)
                    setPage(1)
                  }}
                  className={
                    source === s.source
                      ? 'rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground'
                      : 'rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground hover:text-foreground'
                  }
                >
                  {s.source === 'direct' ? (zh ? '直接访问' : 'Direct') : s.source} ({s.count} · {pct}%)
                </button>
              )
            })}
          </div>
          {totalLeads > 0 ? (
            <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              {sources.map((s, idx) => {
                const tones = ['bg-primary', 'bg-info', 'bg-success', 'bg-warning', 'bg-muted-foreground/50']
                const widthPct = Math.max(2, (s.count / totalLeads) * 100)
                return (
                  <div
                    key={s.source}
                    className={tones[idx % tones.length]}
                    style={{ width: `${widthPct}%` }}
                    title={`${s.source}: ${s.count}`}
                  />
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <DataTable
        columns={columns}
        rows={listQuery.data?.items ?? []}
        getRowId={r => r.emailHash}
        total={listQuery.data?.total ?? 0}
        page={page}
        pageSize={25}
        onPageChange={setPage}
        searchValue={search}
        onSearchChange={next => {
          setSearch(next)
          setPage(1)
        }}
        searchPlaceholder={zh ? '搜索邮箱或渠道…' : 'Search email or source…'}
        isLoading={listQuery.isLoading}
        isFetching={listQuery.isFetching}
        error={listQuery.error}
        onRetry={() => void listQuery.refetch()}
      />
    </div>
  )
}

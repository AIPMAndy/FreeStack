import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, AlertTriangle, Coins, Gift, Loader2, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useAccountWorkspace } from '../commerce/account-context.tsx'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import type { CreditBatchView, CreditLedgerEntryView } from '../commerce/billing/entitlements.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'

export const Route = createFileRoute('/account/credits')({ component: AccountCreditsPage })

const CREDIT_STATUS_LABELS: Record<string, { refresh: string; expired: string; exhausted: string }> = {
  en: { refresh: 'Refresh', expired: 'Expired', exhausted: 'Used up' },
  zh: { refresh: '刷新', expired: '已过期', exhausted: '已用完' },
  ja: { refresh: '更新', expired: '期限切れ', exhausted: '使い切り' },
  ko: { refresh: '새로고침', expired: '만료됨', exhausted: '사용 완료' },
  de: { refresh: 'Aktualisieren', expired: 'Abgelaufen', exhausted: 'Aufgebraucht' },
  fr: { refresh: 'Actualiser', expired: 'Expiré', exhausted: 'Épuisé' },
  es: { refresh: 'Actualizar', expired: 'Caducado', exhausted: 'Agotado' },
  pt: { refresh: 'Atualizar', expired: 'Expirado', exhausted: 'Esgotado' },
}

interface CreditLedgerResponse {
  summary: {
    available: number
    totalGranted: number
    totalSpent: number
    totalHeld: number
    expiringSoon: number
  }
  batches: CreditBatchView[]
  ledger: CreditLedgerEntryView[]
}

function AccountCreditsPage() {
  const { language, dashboard, scope, request, navigateTo } = useAccountWorkspace()
  const ui = getAuthCopy(language)
  const words = settingsCopy[language]
  const statusLabels = CREDIT_STATUS_LABELS[language] ?? CREDIT_STATUS_LABELS.en!
  const nowSeconds = Math.floor(Date.now() / 1000)
  const fmt = new Intl.NumberFormat(language)
  const frozenDisputeCredits = Math.max(0, Number(dashboard.access.frozenDisputeCredits ?? 0))

  const [data, setData] = useState<CreditLedgerResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setErrorMsg('')
    try {
      const result = await request<CreditLedgerResponse>('credits/ledger')
      setData(result)
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setLoading(false)
    }
  }, [request, language])

  useEffect(() => {
    void scope
    void load()
  }, [scope, load])

  function actionLabel(action: string): string {
    switch (action) {
      case 'grant':
        return ui.actionGrant
      case 'spend':
        return ui.actionSpend
      case 'hold':
        return ui.actionHold
      case 'release':
        return ui.actionRelease
      case 'reclaim':
        return ui.actionReclaim
      default:
        return action
    }
  }

  function actionVariant(action: string): 'success' | 'destructive' | 'warning' | 'secondary' {
    if (action === 'grant' || action === 'release') return 'success'
    if (action === 'reclaim') return 'destructive'
    if (action === 'hold') return 'warning'
    return 'secondary'
  }

  const formatDate = (ts: number) => new Date(ts * 1000).toLocaleDateString(language)
  const formatDateTime = (ts: number) => new Date(ts * 1000).toLocaleString(language)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground">
            {ui.navCredits}
          </h1>
          <p className="text-sm text-muted-foreground">{ui.creditsSubtitle}</p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{statusLabels.refresh}</span>
        </Button>
      </div>

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-[var(--radius-card)] border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive-ink">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        </div>
      ) : data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: ui.summaryAvailable, value: data.summary.available },
              { label: ui.summaryGranted, value: data.summary.totalGranted },
              { label: ui.summarySpent, value: data.summary.totalSpent },
              { label: ui.summaryExpiring, value: data.summary.expiringSoon },
            ].map(item => (
              <Card key={item.label}>
                <CardHeader className="pb-2">
                  <CardDescription className="flex items-center gap-1.5 text-xs">
                    <Coins className="size-3.5 text-primary-ink" aria-hidden="true" />
                    <span>{item.label}</span>
                  </CardDescription>
                  <CardTitle className="text-2xl font-semibold tabular-nums">
                    {fmt.format(item.value)}
                  </CardTitle>
                </CardHeader>
              </Card>
            ))}
          </div>

          {frozenDisputeCredits > 0 && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[var(--radius-card)] border border-warning/35 bg-warning/12 px-4 py-2.5 text-xs text-warning-ink">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              <span className="tabular-nums">
                {words.frozenCreditsHeld.replace('{amount}', fmt.format(frozenDisputeCredits))}
              </span>
              <button
                type="button"
                onClick={() => navigateTo('/account/support')}
                className="font-medium underline underline-offset-2 hover:opacity-85"
              >
                {words.frozenCreditsAction}
              </button>
            </div>
          )}

          <Card>
            <CardHeader>
              <CardTitle>{ui.batchesHeading}</CardTitle>
            </CardHeader>
            <CardContent>
              {data.batches.length === 0 ? (
                <p className="text-sm text-muted-foreground">{ui.noBatches}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-border text-xs text-muted-foreground">
                        <th className="py-2.5 pr-4 font-medium">{ui.colSource}</th>
                        <th className="py-2.5 pr-4 font-medium">{ui.colAmount}</th>
                        <th className="py-2.5 pr-4 font-medium">{ui.colRemaining}</th>
                        <th className="py-2.5 pr-4 font-medium">{ui.colExpires}</th>
                        <th className="py-2.5 font-medium">{ui.colStatus}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {data.batches.map(batch => (
                        <tr key={batch.id}>
                          <td className="py-3 pr-4">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-foreground">{batch.sku}</span>
                              {batch.provider === 'bonus' && (
                                <Badge variant="success" className="gap-1 text-[10px]">
                                  <Gift className="size-3" aria-hidden="true" />
                                  {words.welcomeBonusBadge}
                                </Badge>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">{batch.provider}</div>
                          </td>
                          <td className="py-3 pr-4 tabular-nums">{fmt.format(batch.units)}</td>
                          <td className="py-3 pr-4 font-medium tabular-nums">{fmt.format(batch.available)}</td>
                          <td className="py-3 pr-4 text-xs text-muted-foreground tabular-nums">
                            {batch.expires ? formatDate(batch.expires) : ui.neverExpires}
                          </td>
                          <td className="py-3">
                            <Badge
                              variant={
                                batch.revoked ? 'destructive' : (batch.expires !== null && batch.expires <= nowSeconds) || batch.available <= 0 ? 'secondary' : 'success'
                              }
                            >
                              {batch.revoked
                                ? ui.statusRevoked
                                : batch.expires !== null && batch.expires <= nowSeconds
                                  ? statusLabels.expired
                                  : batch.available <= 0
                                    ? statusLabels.exhausted
                                    : ui.statusActive}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{ui.ledgerHeading}</CardTitle>
            </CardHeader>
            <CardContent>
              {data.ledger.length === 0 ? (
                <p className="text-sm text-muted-foreground">{ui.noLedger}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-border text-xs text-muted-foreground">
                        <th className="py-2.5 pr-4 font-medium">{ui.colAction}</th>
                        <th className="py-2.5 pr-4 font-medium">{ui.colAmount}</th>
                        <th className="py-2.5 pr-4 font-medium">{ui.colSource}</th>
                        <th className="py-2.5 font-medium">{ui.colDate}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {data.ledger.map(entry => {
                        const positive = entry.action === 'grant' || entry.action === 'release'
                        return (
                          <tr key={entry.id}>
                            <td className="py-3 pr-4">
                              <Badge variant={actionVariant(entry.action)}>
                                {actionLabel(entry.action)}
                              </Badge>
                            </td>
                            <td
                              className={`py-3 pr-4 font-medium tabular-nums ${
                                positive ? 'text-success-ink' : 'text-foreground'
                              }`}
                            >
                              {positive ? '+' : '-'}
                              {fmt.format(entry.units)}
                            </td>
                            <td className="py-3 pr-4 text-xs text-muted-foreground">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {entry.reason?.startsWith('bonus:') && (
                                  <Badge variant="success" className="gap-1 text-[10px]">
                                    <Gift className="size-3" aria-hidden="true" />
                                    {words.welcomeBonusBadge}
                                  </Badge>
                                )}
                                <span>{entry.reason ?? entry.taskId?.slice(0, 12) ?? entry.batchId.slice(0, 12)}</span>
                              </div>
                            </td>
                            <td className="py-3 text-xs text-muted-foreground tabular-nums">
                              {formatDateTime(entry.created)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  )
}

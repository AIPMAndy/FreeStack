import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, CheckCircle2, Loader2, Lock, Ticket } from 'lucide-react'
import { toast } from 'sonner'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAccountWorkspace } from '../commerce/account-context.tsx'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { messages } from '../commerce/messages.ts'
import type { AccountRedeemHistoryItem } from '../commerce/redeem.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'
import { Input } from '../components/ui/input'

export const Route = createFileRoute('/account/redeem')({ component: AccountRedeemPage })

interface RedeemSubmitResponse {
  recordId: string
  code: string
  batchNo: string
  batchName: string
  kind: 'credits' | 'subscription'
  creditsGranted: number
  planSku: string | null
  periodStarts: number | null
  periodExpires: number | null
  extended: boolean
}

function AccountRedeemPage() {
  const { language, service, dashboard, scope, readOnlyViewAs, request, refresh, productName } = useAccountWorkspace()
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)
  const { space } = dashboard
  const fmt = new Intl.NumberFormat(language)

  const [code, setCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [successMsg, setSuccessMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [history, setHistory] = useState<AccountRedeemHistoryItem[]>([])
  const [loadingHistory, setLoadingHistory] = useState(false)

  const enabled = Boolean(service.canRedeem || space.canRedeem)
  const isOwner = space.role === 'owner'

  useEffect(() => {
    if (typeof window === 'undefined') return
    const queryCode = new URLSearchParams(window.location.search).get('code')?.trim()
    if (queryCode) {
      setCode(queryCode.toUpperCase())
    }
  }, [])

  const loadHistory = useCallback(async () => {
    if (!enabled || !isOwner) return
    setLoadingHistory(true)
    try {
      const res = await request<{ items: AccountRedeemHistoryItem[] }>('redeem-history')
      setHistory(res.items ?? [])
    } catch {
      // Optional history read.
    } finally {
      setLoadingHistory(false)
    }
  }, [enabled, isOwner, request])

  useEffect(() => {
    void scope
    void loadHistory()
  }, [scope, loadHistory])

  function clearCodeFromUrl() {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    if (!url.searchParams.has('code')) return
    url.searchParams.delete('code')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting || !code.trim()) return
    setSubmitting(true)
    setErrorMsg('')
    setSuccessMsg('')
    try {
      const res = await request<RedeemSubmitResponse>('redeem-code', {
        form: { code: code.trim() },
      })
      setCode('')
      clearCodeFromUrl()
      const message = res.kind === 'credits'
        ? ui.redeemSuccessCredits.replace('{units}', fmt.format(res.creditsGranted))
        : res.extended
          ? ui.redeemSuccessExtended.replace('{sku}', productName(res.planSku ?? ''))
          : ui.redeemSuccessPlan.replace('{sku}', productName(res.planSku ?? ''))
      setSuccessMsg(message)
      toast.success(message)
      await refresh()
      void loadHistory()
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground">
          {ui.redeemTitle}
        </h1>
        <p className="text-sm text-muted-foreground">{ui.redeemSubtitle}</p>
      </div>

      {!enabled ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {ui.redeemDisabled}
          </CardContent>
        </Card>
      ) : !isOwner ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {ui.redeemOwnerOnly}
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Ticket className="size-4 text-primary-ink" aria-hidden="true" />
                <span>{ui.redeemLabel}</span>
              </CardTitle>
              <CardDescription>
                {ui.redeemAccountScopeNote} ({copy[space.kind]} · {words[space.role]})
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {successMsg && (
                <div role="status" className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-success/30 bg-success/10 px-3.5 py-2.5 text-xs text-foreground">
                  <CheckCircle2 className="size-4 shrink-0 text-success-ink" aria-hidden="true" />
                  <span>{successMsg}</span>
                </div>
              )}

              {errorMsg && (
                <div role="alert" className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive-ink">
                  <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <form onSubmit={event => void handleSubmit(event)} className="flex flex-wrap items-center gap-3">
                <Input
                  value={code}
                  required
                  maxLength={64}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={ui.redeemPlaceholder}
                  className="max-w-md flex-1 font-mono uppercase tracking-wider"
                  onChange={event => setCode(event.target.value.toUpperCase())}
                />
                <Button
                  type="submit"
                  disabled={submitting || !code.trim() || readOnlyViewAs}
                  title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                >
                  {submitting ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  ) : readOnlyViewAs ? (
                    <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  ) : null}
                  <span>{ui.redeemSubmit}</span>
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{ui.redeemHistoryHeading}</CardTitle>
            </CardHeader>
            <CardContent>
              {loadingHistory && history.length === 0 ? (
                <div className="flex items-center justify-center py-6 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                </div>
              ) : history.length === 0 ? (
                <p className="text-sm text-muted-foreground">{ui.redeemHistoryEmpty}</p>
              ) : (
                <div className="divide-y divide-border/70">
                  {history.map(item => (
                    <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0 text-sm">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="font-mono text-xs font-medium text-foreground">{item.code}</code>
                          <Badge variant={item.status === 'revoked' ? 'destructive' : 'success'}>
                            {item.status === 'revoked' ? ui.statusRevoked : ui.statusActive}
                          </Badge>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {item.batchName}
                          {item.kind === 'credits'
                            ? ` · +${fmt.format(item.creditsGranted)} ${copy.credits}`
                            : ` · ${productName(item.planSku ?? '')}`}
                        </div>
                      </div>
                      <div className="text-xs text-muted-foreground tabular-nums">
                        {new Date(item.createdAt * 1000).toLocaleDateString(language)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}

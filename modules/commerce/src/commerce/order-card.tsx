import { ExternalLink, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { type locale, messages, statusLabel } from './messages.ts'
import type { Charge, OrderSummary } from './order-history.ts'
import { settingsCopy } from './settings-copy.ts'

type Language = ReturnType<typeof locale>

const PROVIDER_LABELS: Record<string, string> = {
  waffo: 'Waffo Pancake',
  dodo: 'Dodo Payments',
  stripe: 'Stripe',
}

const REDEEM_PROVIDER_LABELS: Record<Language, string> = {
  en: 'Redeem Code',
  zh: '兑换码',
  ja: '引き換えコード',
  ko: '리딤 코드',
  de: 'Einlösecode',
  fr: 'Code cadeau',
  es: 'Código de canje',
  pt: 'Código de resgate',
}

const RECEIPT_UI: Record<Language, { open: string; fetch: string; fetching: string }> = {
  en: { open: 'Receipt', fetch: 'Fetch receipt', fetching: 'Fetching…' },
  zh: { open: '查看收据', fetch: '获取收据链接', fetching: '获取中…' },
  ja: { open: '領収書', fetch: '領収書を取得', fetching: '取得中…' },
  ko: { open: '영수증', fetch: '영수증 불러오기', fetching: '불러오는 중…' },
  de: { open: 'Beleg', fetch: 'Beleg abrufen', fetching: 'Lädt…' },
  fr: { open: 'Reçu', fetch: 'Récupérer le reçu', fetching: 'Chargement…' },
  es: { open: 'Recibo', fetch: 'Obtener recibo', fetching: 'Cargando…' },
  pt: { open: 'Recibo', fetch: 'Buscar recibo', fetching: 'Carregando…' },
}

export function formatMoney(language: Language, currency: string, amount: number) {
  const money = new Intl.NumberFormat(language, { style: 'currency', currency })
  return money.format(amount / 10 ** (money.resolvedOptions().maximumFractionDigits ?? 2))
}

function providerName(language: Language, provider: string): string {
  if (provider === 'redeem') return REDEEM_PROVIDER_LABELS[language] ?? REDEEM_PROVIDER_LABELS.en
  return PROVIDER_LABELS[provider] ?? provider
}

function subscription(language: Language, order: OrderSummary, active: boolean) {
  const words = settingsCopy[language]
  const state = order.subscriptionStatus
  const label = state === 'paused' || state === 'ended' || state === 'canceling' || state === 'trialing' || state === 'past_due'
    ? words[state] : undefined
  return [label, active ? words.active : words.inactive].filter(Boolean).join(' · ')
}

export function OrderCard({ order, active, name, language, busy, load, manage, onBackfillReceipts, onScopeChanged }: {
  order: OrderSummary
  active: boolean
  name: string
  language: Language
  busy: boolean
  load: (signal: AbortSignal) => Promise<Charge[]>
  manage: () => void
  onBackfillReceipts?: (orderId: string) => Promise<void>
  onScopeChanged: () => void
}) {
  const copy = messages[language]
  const words = settingsCopy[language]
  const receiptText = RECEIPT_UI[language] ?? RECEIPT_UI.en
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [fetchingReceipts, setFetchingReceipts] = useState(false)
  const [charges, setCharges] = useState<Charge[] | null>()
  const loadRef = useRef(load)
  const scopeChangedRef = useRef(onScopeChanged)
  loadRef.current = load
  scopeChangedRef.current = onScopeChanged
  const date = (time: number) => new Date(time * 1000).toLocaleDateString(language)

  useEffect(() => {
    if (!open) return
    void attempt
    void order.id
    void order.status
    void active
    const controller = new AbortController()
    const { signal } = controller
    setCharges(undefined)
    loadRef.current(signal).then(value => {
      if (!signal.aborted) setCharges(value)
    }).catch(error => {
      if (signal.aborted) return
      if (['scope_changed', 'sign_in_required'].includes(error.message)) scopeChangedRef.current()
      else setCharges(null)
    })
    return () => controller.abort()
  }, [open, attempt, order.id, order.status, active])

  const canFetchReceipts = Boolean(
    onBackfillReceipts &&
    order.provider !== 'redeem' &&
    order.provider !== 'admin' &&
    charges &&
    charges.length > 0 &&
    charges.some(c => !c.receiptUrl),
  )

  async function handleFetchReceipts() {
    if (!onBackfillReceipts || fetchingReceipts) return
    setFetchingReceipts(true)
    try {
      await onBackfillReceipts(order.id)
      setAttempt(n => n + 1)
    } finally {
      setFetchingReceipts(false)
    }
  }

  return (
    <details
      onToggle={event => setOpen(event.currentTarget.open)}
      className="rounded-[var(--radius-card)] border border-border bg-card p-4 transition-colors"
    >
      <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm">
        <span className="font-medium text-foreground">{name}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          <span className="font-semibold text-foreground">{formatMoney(language, order.currency, order.amount)}</span>
          {' · '}{statusLabel(language, order.status)} · <time>{date(order.created)}</time>
        </span>
      </summary>

      <div className="mt-4 space-y-3 border-t border-border/70 pt-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            {providerName(language, order.provider)} · {words.order} {formatMoney(language, order.currency, order.amount)}
          </span>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{order.id}</code>
        </div>

        {order.kind === 'subscription' && (
          <p className="text-xs text-muted-foreground">
            {copy.recurring} · {subscription(language, order, active)}
          </p>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {words.charges}
              {charges?.length === 50 && ` · ${words.recent}`}
            </h3>
            {canFetchReceipts && (
              <button
                type="button"
                disabled={fetchingReceipts}
                onClick={() => void handleFetchReceipts()}
                className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
              >
                <RefreshCw className={`size-3 ${fetchingReceipts ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{fetchingReceipts ? receiptText.fetching : receiptText.fetch}</span>
              </button>
            )}
          </div>

          {charges === undefined ? (
            <p role="status" className="text-xs text-muted-foreground">{copy.checking}</p>
          ) : charges === null ? (
            <p role="alert" className="text-xs text-destructive">
              {copy.error}{' '}
              <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>
                {words.again}
              </button>
            </p>
          ) : !charges.length ? (
            <p className="text-xs text-muted-foreground">{words.noCharge}</p>
          ) : (
            <div className="space-y-2">
              {charges.map(charge => (
                <div
                  key={`${charge.starts ?? 0}-${charge.expires ?? 0}-${charge.amount}-${charge.units}-${charge.refunded}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-border/70 bg-muted/30 px-3 py-2.5 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="font-medium text-foreground tabular-nums">
                      {formatMoney(language, charge.currency, charge.amount)} · {statusLabel(language, charge.refunded ? 'refunded' : 'paid')}
                    </div>
                    {charge.starts && charge.expires && (
                      <div className="text-muted-foreground tabular-nums">
                        {date(charge.starts)} – {date(charge.expires)}
                      </div>
                    )}
                    {charge.units > 0 && (
                      <div className="text-muted-foreground tabular-nums">
                        {words.credits} {charge.units} · {words.held} {charge.held} · {words.spent} {charge.spent}
                      </div>
                    )}
                  </div>
                  {charge.receiptUrl && (
                    <a
                      href={charge.receiptUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                    >
                      <span>{receiptText.open}</span>
                      <ExternalLink className="size-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-xs text-muted-foreground">{words.receipts}</p>
          {order.canManage && (
            <button
              type="button"
              disabled={busy}
              onClick={manage}
              className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-button)] border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
            >
              <span>{copy.manage}</span>
              <ExternalLink className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </details>
  )
}

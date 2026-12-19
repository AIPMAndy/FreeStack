import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, CheckCircle2, Loader2, Lock, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAccountWorkspace } from '../commerce/account-context.tsx'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { messages } from '../commerce/messages.ts'
import { resolveRequestedSku } from '../commerce/offer-selection.ts'
import { formatMoney, OrderCard } from '../commerce/order-card.tsx'
import type { Charge } from '../commerce/order-history.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'

export const Route = createFileRoute('/account/billing')({ component: AccountBillingPage })

function AccountBillingPage() {
  const {
    language,
    dashboard,
    local,
    readOnlyViewAs,
    request,
    refresh,
    startCheckout,
    openPortal,
    backfillReceipts,
    productName,
    displayProduct,
  } = useAccountWorkspace()
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)
  const { space, access, billing } = dashboard

  const [busySku, setBusySku] = useState('')
  const [busyPortal, setBusyPortal] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const products = billing.products.filter(product => product.available && !local)
  const isOwner = space.role === 'owner'
  const skuFromUrl =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('sku')?.trim() ?? '' : ''
  const activeRequestedSku = skuFromUrl
  const skuResolution = resolveRequestedSku(activeRequestedSku, billing.products, local)
  const matchedSku = skuResolution.status === 'matched' ? skuResolution.sku : ''

  useEffect(() => {
    if (!matchedSku) return
    document.getElementById(`offer-${matchedSku}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [matchedSku])

  async function handleBuy(sku: string) {
    if (busySku) return
    setBusySku(sku)
    setErrorMsg('')
    try {
      await startCheckout(sku)
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusySku('')
    }
  }

  async function handlePortal(orderId: string) {
    if (busyPortal) return
    setBusyPortal(true)
    setErrorMsg('')
    try {
      await openPortal(orderId)
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyPortal(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground">
          {ui.navBilling}
        </h1>
        <p className="text-sm text-muted-foreground">{ui.billingSubtitle}</p>
      </div>

      {!isOwner ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {ui.ownerOnlyBilling}
          </CardContent>
        </Card>
      ) : (
        <>
          {errorMsg && (
            <div role="alert" className="flex items-center gap-2 rounded-[var(--radius-card)] border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive-ink">
              <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {skuResolution.status === 'unavailable' && (
            <div role="status" className="rounded-[var(--radius-card)] border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
              {words.requestedSkuUnavailable} (<code className="font-mono">{skuResolution.sku}</code>)
            </div>
          )}

          {products.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>{copy.topUp}</CardTitle>
                {skuResolution.status === 'matched' && (
                  <CardDescription className="flex items-center gap-1.5 text-primary-ink">
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    <span>{words.selectedOffer}</span>
                  </CardDescription>
                )}
              </CardHeader>
              <CardContent>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {products.map(product => {
                    const item = displayProduct(product)
                    const selected = matchedSku === product.sku
                    const isBusy = busySku === product.sku
                    return (
                      <article
                        key={product.sku}
                        id={`offer-${product.sku}`}
                        data-sku={product.sku}
                        data-selected={selected ? 'true' : undefined}
                        className={`flex flex-col justify-between gap-4 rounded-[var(--radius-card)] border p-5 transition-colors ${
                          selected
                            ? 'border-primary bg-primary/4 ring-1 ring-primary/30'
                            : 'border-border bg-background/50'
                        }`}
                      >
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-display text-base font-[var(--heading-weight)] text-foreground">
                              {item.name}
                            </h3>
                            {selected && (
                              <Badge variant="default" className="text-[10px]">
                                <Sparkles className="size-3" aria-hidden="true" />
                                <span>{words.active}</span>
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{item.cadence}</p>
                          {item.detail && <p className="text-xs leading-relaxed text-muted-foreground">{item.detail}</p>}
                        </div>

                        <div className="flex items-end justify-between gap-3 border-t border-border/60 pt-4">
                          <strong className="font-display text-2xl font-semibold text-foreground tabular-nums">
                            {formatMoney(language, product.currency, product.amount)}
                          </strong>
                          <Button
                            type="button"
                            size="sm"
                            disabled={Boolean(busySku) || readOnlyViewAs}
                            title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                            onClick={() => void handleBuy(product.sku)}
                          >
                            {isBusy ? (
                              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                            ) : readOnlyViewAs ? (
                              <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                            ) : null}
                            <span>{copy.checkout}</span>
                          </Button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Orders & Official Receipts */}
          <Card>
            <CardHeader>
              <CardTitle>
                {copy.orders}
                {billing.orders.length === 50 ? ` · ${words.recent}` : ''}
              </CardTitle>
              <CardDescription>{words.receipts}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {billing.orders.length === 0 ? (
                <p className="text-sm text-muted-foreground">{copy.emptyOrders}</p>
              ) : (
                billing.orders.map(order => {
                  const product = billing.products.find(candidate => candidate.sku === order.sku)
                  return (
                    <OrderCard
                      key={order.id}
                      order={order}
                      language={language}
                      busy={busyPortal}
                      active={access.subscriptions.includes(order.id)}
                      name={product ? displayProduct(product).name : productName(order.sku)}
                      load={signal => request<Charge[]>(`charges?id=${encodeURIComponent(order.id)}`, { signal })}
                      onBackfillReceipts={orderId => backfillReceipts(orderId)}
                      onScopeChanged={() => void refresh(copy.changed)}
                      manage={() => void handlePortal(order.id)}
                    />
                  )
                })
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}

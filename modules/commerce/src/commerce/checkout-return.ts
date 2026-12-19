import { type ActiveSpace, viewKey } from './account-events.ts'
import type { OrderSummary } from './order-history.ts'

const returnKey = 'starter-checkout:return'
const delays = [2000, 4000, 7000, 11000, 15000]

// This tab-local marker only selects a recent order. Payment and access always come from the server.
export function rememberCheckout(space: ActiveSpace, order: string) {
  try {
    sessionStorage.setItem(returnKey, JSON.stringify({ view: viewKey(space), order, expires: Date.now() + 30 * 60_000 }))
  } catch { /* Storage is optional. */ }
}

export function forgetCheckout() {
  try { sessionStorage.removeItem(returnKey) } catch { /* Storage is optional. */ }
}

function pendingReturn(space: ActiveSpace, orders: OrderSummary[]) {
  try {
    const raw = sessionStorage.getItem(returnKey)
    if (!raw) return
    const hint = JSON.parse(raw)
    const order = orders.find(item => item.id === hint?.order)
    if (hint?.view === viewKey(space) && order && ['open', 'paid'].includes(order.status) &&
        Number.isSafeInteger(hint.expires) && hint.expires > Date.now()) {
      const expires = Math.min(hint.expires, Date.now() + 45_000)
      const attempt = Number.isSafeInteger(hint.attempt) && hint.attempt > 0 ? Number(hint.attempt) : 0
      return { order, expires, attempt, raw }
    }
  } catch { /* Ignore malformed or inaccessible storage. */ }
  forgetCheckout()
}

type Reconcile = (orderId: string, signal: AbortSignal, initialPaid: boolean) => Promise<boolean>

// The account page owns the lifetime of the watcher. A manual retry uses its own
// request controller and remains available after the automatic budget runs out.
export function watchCheckout(space: ActiveSpace, orders: OrderSummary[], page: AbortSignal,
  reconcile: Reconcile, done: () => void, changed: () => void) {
  const hint = pendingReturn(space, orders)
  if (!hint || page.aborted) return
  const { order, expires } = hint
  let { attempt, raw } = hint
  let automatic = true
  let timer: number | undefined
  let request: AbortController | undefined
  let stopped = false

  function save() {
    try {
      if (sessionStorage.getItem(returnKey) !== raw) return
      raw = JSON.stringify({ view: viewKey(space), order: order.id, expires, attempt })
      sessionStorage.setItem(returnKey, raw)
    } catch { /* Keep the in-memory budget. */ }
  }
  function stopAutomatic() {
    if (!automatic) return
    automatic = false
    window.clearTimeout(timer)
    window.clearTimeout(deadline)
    try {
      if (sessionStorage.getItem(returnKey) === raw) forgetCheckout()
    } catch { /* Storage may have been disabled. */ }
  }
  function dispose() {
    stopped = true
    request?.abort()
    window.clearTimeout(timer)
    window.clearTimeout(deadline)
    document.removeEventListener('visibilitychange', visibility)
    page.removeEventListener('abort', dispose)
  }
  function schedule() {
    if (!automatic || stopped || request) return
    if (attempt >= delays.length || Date.now() >= expires) return stopAutomatic()
    if (document.visibilityState !== 'visible') return
    window.clearTimeout(timer)
    timer = window.setTimeout(() => void check('auto'), delays[attempt])
  }
  function visibility() {
    if (document.visibilityState === 'hidden') {
      window.clearTimeout(timer)
      request?.abort()
    } else schedule()
  }

  async function check(mode: 'initial' | 'auto' | 'manual') {
    if (stopped || request || document.visibilityState !== 'visible') return
    if (mode !== 'manual' && (!automatic || Date.now() >= expires)) return stopAutomatic()
    window.clearTimeout(timer)
    if (mode === 'auto') {
      attempt++
      save()
    }
    // Use the same cancellable deadline in browsers without AbortSignal.any/timeout.
    const controller = new AbortController()
    request = controller
    const timeout = window.setTimeout(() => controller.abort(), 5000)
    try {
      const complete = await reconcile(order.id, controller.signal, mode === 'initial')
      if (complete && !controller.signal.aborted) {
        stopAutomatic()
        dispose()
        done()
      }
    } catch (error) {
      if (!controller.signal.aborted && error instanceof Error && ['scope_changed', 'sign_in_required'].includes(error.message)) {
        stopAutomatic()
        dispose()
        changed()
      }
    } finally {
      window.clearTimeout(timeout)
      request = undefined
      schedule()
    }
  }

  const deadline = window.setTimeout(() => {
    stopAutomatic()
    request?.abort()
  }, expires - Date.now())
  page.addEventListener('abort', dispose, { once: true })
  document.addEventListener('visibilitychange', visibility)
  save()
  if (order.status === 'paid') void check('initial')
  else schedule()
  return () => void check('manual')
}

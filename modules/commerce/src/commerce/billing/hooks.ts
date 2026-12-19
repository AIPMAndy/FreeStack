import type { PaymentAdapter, PaymentLifecycleHooks, ProviderPolicy } from './types.ts'

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

const lifecycleHooks = new Map<string | symbol, PaymentLifecycleHooks>()

export function registerPaymentLifecycleHooks(hooks: PaymentLifecycleHooks): () => void {
  const key: string | symbol = hooks.id ?? Symbol('payment-lifecycle-hook')
  lifecycleHooks.set(key, hooks)
  return () => {
    if (lifecycleHooks.get(key) === hooks) lifecycleHooks.delete(key)
  }
}

export function fireLifecycleHook<K extends Exclude<keyof PaymentLifecycleHooks, 'id'>>(
  hookName: K,
  payload: Parameters<NonNullable<PaymentLifecycleHooks[K]>>[0],
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  const tasks: Promise<unknown>[] = []
  for (const hooks of lifecycleHooks.values()) {
    const fn = hooks[hookName] as ((arg: typeof payload) => Promise<void> | void) | undefined
    if (!fn) continue
    try {
      tasks.push(Promise.resolve(fn(payload)).catch(() => {}))
    } catch {
      // Isolate synchronous hook errors.
    }
  }
  if (tasks.length === 0) return Promise.resolve()
  const settled = Promise.allSettled(tasks).then(() => undefined)
  if (waitUntil) {
    waitUntil(settled)
    return Promise.resolve()
  }
  return settled
}

const providerPolicies = new Map<string, ProviderPolicy>()

export function registerProviderPolicy(provider: string, policy: ProviderPolicy) {
  providerPolicies.set(provider, policy)
}

export function getProviderPolicy(provider: string, adapter?: PaymentAdapter): ProviderPolicy {
  const registered = providerPolicies.get(provider)
  return {
    canManagePortal: adapter?.canManagePortal ?? registered?.canManagePortal ?? defaultProviderPolicy.canManagePortal,
    validateSubscription: adapter?.validateSubscription ?? registered?.validateSubscription ?? defaultProviderPolicy.validateSubscription,
    resolvePayment: adapter?.resolvePayment ?? registered?.resolvePayment ?? defaultProviderPolicy.resolvePayment,
    beforePaymentApply: adapter?.beforePaymentApply ?? registered?.beforePaymentApply,
    afterPaymentStatements: adapter?.afterPaymentStatements ?? registered?.afterPaymentStatements,
  }
}

export const defaultProviderPolicy: ProviderPolicy = {
  async canManagePortal(_db, _env, order) {
    return Boolean(order.customer_ref)
  },
  validateSubscription(event, order) {
    if (order.kind !== 'subscription' || !positive(event.at) || Boolean(event.replacementSku)) {
      return { valid: false }
    }
    if (order.subscription_ref && order.subscription_ref !== event.subscription) return { valid: false }
    if (order.customer_ref && event.customer && order.customer_ref !== event.customer) return { valid: false }
    return { valid: true, replacement: false }
  },
  resolvePayment(event, order, products) {
    const changedProduct = order.kind === 'subscription' && event.product !== order.product_ref
      ? products.find(p => p.kind === 'subscription' && p.currency === order.currency && p.refs[order.provider] === event.product)
      : undefined
    return { changedProduct, mismatch: event.product !== order.product_ref && !changedProduct }
  },
}

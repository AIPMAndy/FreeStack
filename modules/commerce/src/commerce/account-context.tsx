import type { QueryClient } from '@tanstack/react-query'
import { createContext, useContext } from 'react'

/**
 * Anti-cross-account cache isolation for the Account workspace and React Query:
 * cancel in-flight slow queries before removing cached private entries.
 * Scoped view keys are derived via `viewKey(space)` in `account-events.ts`.
 */
export async function clearPrivateAccountQueries(queryClient: QueryClient): Promise<void> {
  await queryClient.cancelQueries()
  queryClient.removeQueries()
}
import type { CommerceApiOptions, CommerceStatusResponse } from './auth/client.ts'
import type { locale } from './messages.ts'
import type { OrderSummary } from './order-history.ts'
import type { Settings } from './settings.ts'

export type AccountLanguage = ReturnType<typeof locale>

export interface AccountSpace {
  id: string
  kind: 'personal' | 'team'
  role: 'owner' | 'member'
}

export interface AccountState {
  accountId: string
  kind: 'personal' | 'team'
  role: 'owner' | 'member'
  scopeVersion: number
  session?: string
  teams: boolean
  agent: boolean
  files?: boolean
  canAvatar?: boolean
  canRedeem?: boolean
  readOnlyViewAs?: boolean
  accounts: AccountSpace[]
  settings?: Settings
}

export interface OpenDisputeSummary {
  disputeRef: string
  paymentRef: string
  provider: string
  status: string
  stage: string
  disputeAmount: number | null
  currency: string | null
  reason: string | null
  evidenceDueAt: number | null
  frozenCredits: number
  createdAt: number
  sku: string | null
}

export interface AccountAccess {
  units: number
  features: string[]
  subscriptions: string[]
  frozenDisputeCredits?: number
  openDisputes?: OpenDisputeSummary[]
}

export interface AccountProduct {
  sku: string
  amount: number
  currency: string
  available: boolean
  kind: 'pack' | 'subscription' | 'feature'
  units: number
  interval?: string
  display?: Record<string, { name: string; description?: string }>
}

export interface AccountBilling {
  orders: OrderSummary[]
  products: AccountProduct[]
}

export interface AccountMember {
  id: string
  role: string
  name?: string
}

export interface AccountDashboard {
  space: AccountState
  access: AccountAccess
  billing: AccountBilling
  memberRows: AccountMember[]
}

export type AccountBannerKey =
  | 'emailVerifiedDone'
  | 'emailVerifyInvalid'
  | 'emailVerifySignInFirst'
  | 'verificationSent'
  | 'linkMismatch'
  | 'linkConflict'
  | 'linkEmailUnverified'
  | 'linkSuccess'
  | 'deleteTeamFirst'

export interface AccountContextValue {
  language: AccountLanguage
  setLanguage: (next: AccountLanguage) => void
  service: CommerceStatusResponse
  dashboard: AccountDashboard
  scope: string
  local: boolean
  busy: boolean
  readOnlyViewAs: boolean
  banner?: AccountBannerKey
  clearBanner: () => void
  retryPayment?: () => void
  pendingInvite: string
  clearPendingInvite: () => void
  requestedSku: string
  supportOpenCount: number
  setSupportOpenCount: (count: number) => void
  signal: AbortSignal
  request: <T>(path: string, config?: CommerceApiOptions) => Promise<T>
  refresh: (notice?: string) => Promise<void>
  notifyChanged: () => Promise<void>
  switchSpace: (accountId: string) => Promise<void>
  logout: () => Promise<void>
  startCheckout: (sku: string) => Promise<void>
  openPortal: (orderId: string) => Promise<void>
  backfillReceipts: (orderId?: string) => Promise<void>
  updateSettingsLocal: (updater: (prev: Settings) => Settings) => void
  navigateTo: (subpath: string) => void
  productName: (sku: string) => string
  displayProduct: (product: AccountProduct) => { name: string; cadence: string; detail?: string }
}

export const AccountWorkspaceContext = createContext<AccountContextValue | null>(null)

export function useAccountWorkspace(): AccountContextValue {
  const ctx = useContext(AccountWorkspaceContext)
  if (!ctx) {
    throw new Error('useAccountWorkspace must be used within /account layout')
  }
  return ctx
}

export function randomIdempotencyKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('')
}

export function clearCheckoutSnapshots(accountId?: string): void {
  try {
    const prefix = accountId ? `starter-checkout:${accountId}/` : 'starter-checkout:'
    for (let i = window.sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = window.sessionStorage.key(i)
      if (k?.startsWith(prefix)) window.sessionStorage.removeItem(k)
    }
  } catch {
    // Storage optional.
  }
}

export function isBlockingSubscription(order: OrderSummary): boolean {
  if (order.kind !== 'subscription') return false
  if (order.subscriptionStatus === 'ended') return false
  return order.status === 'paid' || order.subscriptionStatus !== null
}

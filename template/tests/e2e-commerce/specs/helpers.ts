import { randomBytes } from 'node:crypto'
import type { BrowserContext, Page } from '@playwright/test'

export interface E2EStateSnapshot {
  orders: Array<{
    id: string
    account_id: string
    provider: string
    environment: string
    sku: string
    kind: string
    status: string
    subscription_status: string | null
    subscription_ref: string | null
  }>
  charges: Array<{
    id: string
    order_id: string
    provider: string
    payment_ref: string
    minor_amount: number
    units: number
    refunded: number
  }>
  ledger: Array<{
    batch_id: string
    task_id: string
    action: string
    units: number
  }>
  refunds: Array<{
    provider: string
    refund_ref: string
    payment_ref: string
    amount: number | null
    full_confirmed: number
    status: string
  }>
  disputes: Array<{
    provider: string
    payment_ref: string
    dispute_ref: string
    status: string
    stage: string
    reclaim_applied: number
    reclaimed_credits: number
    shortfall_credits: number
  }>
  reviews: Array<{
    provider: string
    event_ref: string
    order_id: string | null
    reason: string
  }>
  freezes: Array<{
    batch_id: string
    dispute_payment_ref: string
    frozen_units: number
    status: string
  }>
  redeemCodes: Array<{
    code: string
    batch_no: string
    status: string
    redeemed_account_id: string | null
  }>
  redeemRecords: Array<{
    id: string
    code: string
    kind: string
    status: string
    order_id: string
    charge_id: string
    reclaimed_credits: number
  }>
  serviceWindows: Array<{
    order_id: string
    status: string
    expires_at: number
  }>
  users: Array<{
    id: string
    login_hash: string
    email_verified: number
  }>
}

export function getBaseUrl(): string {
  const port = process.env.E2E_COMMERCE_PORT
  if (!port) throw new Error('E2E_COMMERCE_PORT is missing. Run via pnpm run test:e2e:commerce:mock.')
  return `http://127.0.0.1:${port}`
}

export function getAdminHelperToken(): string {
  const token = process.env.E2E_ADMIN_TEST_TOKEN
  if (!token) throw new Error('E2E_ADMIN_TEST_TOKEN is missing.')
  return token
}

export function randomKey(prefix = 'e2e'): string {
  return `${prefix}_${randomBytes(10).toString('hex')}`
}

export async function isolateMockNetwork(context: BrowserContext, baseUrl: string) {
  const allowedOrigin = new URL(baseUrl).origin
  await context.route('**/*', async (route) => {
    const reqUrl = route.request().url()
    if (reqUrl.startsWith('https://mock-cashier.local/')) {
      const parsed = new URL(reqUrl)
      const rewritten = `${allowedOrigin}${parsed.pathname}${parsed.search}`
      await route.fulfill({
        status: 302,
        headers: { Location: rewritten },
      })
      return
    }
    if (reqUrl.startsWith(allowedOrigin) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
      await route.continue()
      return
    }
    await route.abort()
  })
}

export async function registerTestUser(page: Page, baseUrl: string, emailPrefix = 'buyer') {
  const email = `${emailPrefix}-${randomBytes(4).toString('hex')}@e2e.local`
  const password = `TestPass!${randomBytes(4).toString('hex')}`
  const regRes = await page.request.post(`${baseUrl}/api/commerce/auth/password/register`, {
    headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
    data: { email, password, language: 'en' },
  })
  if (!regRes.ok()) {
    throw new Error(`Registration failed (${regRes.status()}): ${await regRes.text()}`)
  }
  const acctRes = await page.request.get(`${baseUrl}/api/commerce/account`)
  if (!acctRes.ok()) {
    throw new Error(`Account fetch failed (${acctRes.status()}): ${await acctRes.text()}`)
  }
  const account = (await acctRes.json()) as { accountId: string; scopeVersion: number; session: string }
  const sessionRes = await page.request.get(`${baseUrl}/api/commerce/session`)
  const sessionData = (await sessionRes.json()) as { userId: string }
  return {
    email,
    password,
    userId: sessionData.userId,
    accountId: account.accountId,
    scopeHeader: `${account.accountId}:${account.scopeVersion}`,
    sessionHeader: account.session,
    authHeaders: {
      Origin: baseUrl,
      'Content-Type': 'application/json',
      'X-Account-Scope': `${account.accountId}:${account.scopeVersion}`,
      'X-Account-Session': account.session,
    },
  }
}

export async function startCheckout(
  page: Page,
  baseUrl: string,
  authHeaders: Record<string, string>,
  sku: string,
  key = randomKey('co'),
) {
  const res = await page.request.post(`${baseUrl}/api/commerce/checkout`, {
    headers: authHeaders,
    data: { sku, key, language: 'en' },
  })
  const data = (await res.json().catch(() => ({}))) as { order?: string; url?: string; error?: string }
  return { status: res.status(), ok: res.ok(), data }
}

export async function fetchE2EState(page: Page, baseUrl: string): Promise<E2EStateSnapshot> {
  const res = await page.request.get(`${baseUrl}/__e2e/state`, {
    headers: { 'X-E2E-Token': getAdminHelperToken() },
  })
  if (!res.ok()) throw new Error(`State read failed: ${res.status()}`)
  return (await res.json()) as E2EStateSnapshot
}

export async function deliverWebhook(
  page: Page,
  baseUrl: string,
  payload: {
    provider: 'stripe' | 'dodo' | 'waffo'
    eventId?: string
    body: Record<string, unknown>
    upstream?: Record<string, unknown>
  },
) {
  const res = await page.request.post(`${baseUrl}/__e2e/webhook`, {
    headers: {
      'Content-Type': 'application/json',
      'X-E2E-Token': getAdminHelperToken(),
    },
    data: payload,
  })
  return { status: res.status(), ok: res.ok(), text: await res.text() }
}

export async function seedHelper(page: Page, baseUrl: string, body: Record<string, unknown>) {
  const res = await page.request.post(`${baseUrl}/__e2e/seed`, {
    headers: {
      'Content-Type': 'application/json',
      'X-E2E-Token': getAdminHelperToken(),
    },
    data: body,
  })
  if (!res.ok()) throw new Error(`Seed helper failed (${res.status()}): ${await res.text()}`)
  return res.json()
}

export async function readEntitlements(page: Page, baseUrl: string, authHeaders: Record<string, string>) {
  const res = await page.request.get(`${baseUrl}/api/commerce/entitlements`, {
    headers: {
      'X-Account-Scope': authHeaders['X-Account-Scope'],
      'X-Account-Session': authHeaders['X-Account-Session'],
    },
  })
  return (await res.json()) as { units: number; features?: string[]; subscriptions?: unknown[] }
}

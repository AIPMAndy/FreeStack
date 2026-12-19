import { appendFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from '@playwright/test'

export interface ManifestEntry {
  runId: string
  provider: 'stripe' | 'dodo' | 'waffo'
  kind: 'subscription' | 'checkout_session' | 'payment_intent' | 'payment'
  id: string
  accountId?: string
  amountStr?: string
  currency?: string
  createdAt: string
}

const MANIFEST_DIR = resolve(process.cwd(), 'test-results', 'sandbox-manifests')

export function appendSandboxManifest(entry: Omit<ManifestEntry, 'runId' | 'createdAt'>) {
  const runId = process.env.E2E_COMMERCE_RUN_ID ?? 'manual'
  mkdirSync(MANIFEST_DIR, { recursive: true })
  const record: ManifestEntry = {
    ...entry,
    runId,
    createdAt: new Date().toISOString(),
  }
  // Write-Ahead Log BEFORE invoking external checkout actions so crashes remain recoverable.
  appendFileSync(resolve(MANIFEST_DIR, `${runId}.jsonl`), JSON.stringify(record) + '\n', 'utf8')
}

export function assertTestModeOnly(provider: 'stripe' | 'dodo' | 'waffo') {
  if (process.env.COMMERCE_MODE === 'live') {
    throw new Error(`Refusing real ${provider} sandbox run while COMMERCE_MODE=live.`)
  }
  if (provider === 'stripe') {
    const key = process.env.STRIPE_TEST_SECRET_KEY || process.env.STRIPE_SECRET_KEY || ''
    if (key.startsWith('sk_live_')) {
      throw new Error('Refusing Stripe sandbox run with sk_live_ secret key.')
    }
  }
}

export function skipOrFailMissingCreds(provider: 'stripe' | 'dodo' | 'waffo', required: string[]) {
  assertTestModeOnly(provider)
  const missing = required.filter((name) => {
    if (name === 'STRIPE_TEST_SECRET_KEY') {
      const k = process.env.STRIPE_TEST_SECRET_KEY || process.env.STRIPE_SECRET_KEY || ''
      return !k.startsWith('sk_test_')
    }
    return !process.env[name]
  })
  if (missing.length === 0) return
  const message = `${provider} sandbox credentials missing: ${missing.join(', ')}`
  if (process.env.E2E_REQUIRE_REAL_SANDBOX === '1') {
    throw new Error(message)
  }
  test.skip(true, message)
}

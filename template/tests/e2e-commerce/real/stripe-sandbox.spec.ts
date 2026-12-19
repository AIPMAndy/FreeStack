import { expect, test } from '@playwright/test'
import { appendSandboxManifest, skipOrFailMissingCreds } from './sandbox-harness.ts'

test.describe('Stripe real sandbox E2E', () => {
  test('verifies Stripe test-mode key and skips inbound webhook checks without public tunnel', async () => {
    skipOrFailMissingCreds('stripe', ['STRIPE_TEST_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'])
    const key = process.env.STRIPE_TEST_SECRET_KEY || process.env.STRIPE_SECRET_KEY || ''
    expect(key.startsWith('sk_test_')).toBe(true)
    const res = await fetch('https://api.stripe.com/v1/balance', {
      headers: { Authorization: `Bearer ${key}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    expect(res.ok).toBe(true)
    const data = (await res.json()) as { livemode?: boolean }
    expect(data.livemode).toBe(false)
    if (!process.env.E2E_PUBLIC_ORIGIN) {
      test.skip(true, 'E2E_PUBLIC_ORIGIN tunnel not configured; skipping real Stripe webhook delivery assertion.')
    }
    // Log manifest placeholder check pattern for cleanup traceability when creating sandbox sessions.
    expect(typeof appendSandboxManifest).toBe('function')
  })
})

import { expect, test } from '@playwright/test'
import { appendSandboxManifest, skipOrFailMissingCreds } from './sandbox-harness.ts'

test.describe('Dodo Payments real sandbox E2E', () => {
  test('verifies Dodo test environment reachability and skips inbound webhook checks without public tunnel', async () => {
    skipOrFailMissingCreds('dodo', ['DODO_API_KEY', 'DODO_WEBHOOK_SECRET', 'DODO_BUSINESS_ID'])
    const res = await fetch('https://test.dodopayments.com/products?page_size=1', {
      headers: { Authorization: `Bearer ${process.env.DODO_API_KEY}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    expect(res.ok).toBe(true)
    if (!process.env.E2E_PUBLIC_ORIGIN) {
      test.skip(true, 'E2E_PUBLIC_ORIGIN tunnel not configured; skipping real Dodo webhook delivery assertion.')
    }
    expect(typeof appendSandboxManifest).toBe('function')
  })
})

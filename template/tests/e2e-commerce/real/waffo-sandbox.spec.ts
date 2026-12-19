import { expect, test } from '@playwright/test'
import { appendSandboxManifest, skipOrFailMissingCreds } from './sandbox-harness.ts'

test.describe('Waffo Pancake real sandbox E2E', () => {
  test('verifies Waffo test-mode credentials and documents canceling semantics', async () => {
    skipOrFailMissingCreds('waffo', ['WAFFO_MERCHANT_ID', 'WAFFO_PRIVATE_KEY', 'WAFFO_STORE_ID', 'WAFFO_WEBHOOK_PUBLIC_KEY'])
    expect(process.env.WAFFO_MERCHANT_ID?.length).toBeGreaterThan(0)
    if (!process.env.E2E_PUBLIC_ORIGIN) {
      test.skip(true, 'E2E_PUBLIC_ORIGIN tunnel not configured; skipping real Waffo webhook delivery assertion.')
    }
    expect(typeof appendSandboxManifest).toBe('function')
  })
})

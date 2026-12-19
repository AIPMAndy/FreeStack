import type { FullConfig } from '@playwright/test'
import { cleanupStaleTempDirs } from './sandbox-cleanup.mjs'

export default async function globalSetup(_config: FullConfig) {
  cleanupStaleTempDirs()
  const isMock = process.env.E2E_COMMERCE_MOCK !== '0'
  const requireSandbox = process.env.E2E_REQUIRE_REAL_SANDBOX === '1'

  const stripeKey = process.env.STRIPE_TEST_SECRET_KEY || process.env.STRIPE_SECRET_KEY || ''
  if (stripeKey.startsWith('sk_live_')) {
    throw new Error('REFUSING E2E RUN: STRIPE_SECRET_KEY starts with sk_live_. Use sk_test_ credentials only.')
  }
  if (process.env.COMMERCE_MODE === 'live') {
    throw new Error('REFUSING E2E RUN: COMMERCE_MODE is set to live.')
  }

  const sandboxStatus = [
    {
      name: 'stripe',
      missing: [
        !stripeKey.startsWith('sk_test_') ? 'STRIPE_TEST_SECRET_KEY(sk_test_*)' : '',
        !process.env.STRIPE_WEBHOOK_SECRET ? 'STRIPE_WEBHOOK_SECRET' : '',
      ].filter(Boolean),
    },
    {
      name: 'dodo',
      missing: ['DODO_API_KEY', 'DODO_WEBHOOK_SECRET', 'DODO_BUSINESS_ID'].filter((k) => !process.env[k]),
    },
    {
      name: 'waffo',
      missing: ['WAFFO_MERCHANT_ID', 'WAFFO_PRIVATE_KEY', 'WAFFO_STORE_ID', 'WAFFO_WEBHOOK_PUBLIC_KEY'].filter((k) => !process.env[k]),
    },
  ]

  for (const row of sandboxStatus) {
    const label = row.missing.length === 0 ? 'READY' : `SKIPPED (missing ${row.missing.join(', ')})`
    process.stdout.write(`[sandbox-check] ${row.name}: ${label}\n`)
  }

  if (!isMock && requireSandbox) {
    const missingAny = sandboxStatus.filter((r) => r.missing.length > 0)
    if (missingAny.length > 0) {
      throw new Error(
        `E2E_REQUIRE_REAL_SANDBOX=1 but sandbox credentials are missing: ${missingAny.map((m) => `${m.name}(${m.missing.join(',')})`).join('; ')}`,
      )
    }
  }
}

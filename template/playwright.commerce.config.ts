import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

const isSandboxOnly = process.argv.some((arg) => arg.includes('sandbox-'))

if (!process.env.E2E_COMMERCE_RUN_ID) {
  process.env.E2E_COMMERCE_RUN_ID = randomBytes(4).toString('hex')
}
if (!process.env.E2E_COMMERCE_DB_ID) {
  process.env.E2E_COMMERCE_DB_ID = randomUUID()
}
if (!process.env.E2E_COMMERCE_AUTH_SECRET) {
  process.env.E2E_COMMERCE_AUTH_SECRET = randomBytes(32).toString('hex')
}
if (!process.env.E2E_STRIPE_WEBHOOK_SECRET) {
  process.env.E2E_STRIPE_WEBHOOK_SECRET = `whsec_${randomBytes(24).toString('hex')}`
}
if (!process.env.E2E_STRIPE_API_KEY) {
  process.env.E2E_STRIPE_API_KEY = `sk_test_mock_${randomBytes(12).toString('hex')}`
}
if (!process.env.E2E_DODO_WEBHOOK_SECRET) {
  process.env.E2E_DODO_WEBHOOK_SECRET = `whsec_${randomBytes(32).toString('base64')}`
}
if (!process.env.E2E_DODO_API_KEY) {
  process.env.E2E_DODO_API_KEY = `dodo_test_mock_${randomBytes(12).toString('hex')}`
}
if (!process.env.E2E_DODO_BUSINESS_ID) {
  process.env.E2E_DODO_BUSINESS_ID = 'biz_e2e_mock_001'
}
if (!process.env.E2E_WAFFO_MERCHANT_ID) {
  process.env.E2E_WAFFO_MERCHANT_ID = 'MER_E2EMOCK000000000000000'
}
if (!process.env.E2E_WAFFO_STORE_ID) {
  process.env.E2E_WAFFO_STORE_ID = 'STO_E2EMOCK000000000000000'
}
if (!process.env.E2E_WAFFO_PRIVATE_KEY || !process.env.E2E_WAFFO_PUBLIC_KEY) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
  process.env.E2E_WAFFO_PRIVATE_KEY = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  process.env.E2E_WAFFO_PUBLIC_KEY = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
}
if (!process.env.E2E_COMMERCE_PERSIST_DIR) {
  process.env.E2E_COMMERCE_PERSIST_DIR = join(tmpdir(), `a7s-commerce-e2e-${process.env.E2E_COMMERCE_RUN_ID}`)
}
if (!process.env.E2E_ADMIN_TEST_TOKEN) {
  process.env.E2E_ADMIN_TEST_TOKEN = createHmac('sha256', process.env.E2E_COMMERCE_AUTH_SECRET)
    .update('e2e-admin-helper')
    .digest('hex')
}

const mockEnv: Record<string, string> = {
  E2E_COMMERCE_MOCK: isSandboxOnly ? '0' : '1',
  E2E_COMMERCE_RUN_ID: process.env.E2E_COMMERCE_RUN_ID,
  E2E_COMMERCE_DB_ID: process.env.E2E_COMMERCE_DB_ID,
  E2E_COMMERCE_AUTH_SECRET: process.env.E2E_COMMERCE_AUTH_SECRET,
  E2E_COMMERCE_PERSIST_DIR: process.env.E2E_COMMERCE_PERSIST_DIR,
  E2E_STRIPE_API_KEY: process.env.E2E_STRIPE_API_KEY,
  E2E_STRIPE_WEBHOOK_SECRET: process.env.E2E_STRIPE_WEBHOOK_SECRET,
  E2E_DODO_API_KEY: process.env.E2E_DODO_API_KEY,
  E2E_DODO_WEBHOOK_SECRET: process.env.E2E_DODO_WEBHOOK_SECRET,
  E2E_DODO_BUSINESS_ID: process.env.E2E_DODO_BUSINESS_ID,
  E2E_WAFFO_MERCHANT_ID: process.env.E2E_WAFFO_MERCHANT_ID,
  E2E_WAFFO_STORE_ID: process.env.E2E_WAFFO_STORE_ID,
  E2E_WAFFO_PRIVATE_KEY: process.env.E2E_WAFFO_PRIVATE_KEY,
  E2E_WAFFO_PUBLIC_KEY: process.env.E2E_WAFFO_PUBLIC_KEY,
  E2E_ADMIN_TEST_TOKEN: process.env.E2E_ADMIN_TEST_TOKEN,
  E2E_PUBLIC_ORIGIN: process.env.E2E_PUBLIC_ORIGIN ?? '',
  CF_SEND_TELEMETRY: 'false',
  CLOUDFLARE_CF_FETCH_ENABLED: 'false',
}

export default defineConfig({
  testDir: 'tests/e2e-commerce',
  workers: 1,
  fullyParallel: false,
  globalSetup: './tests/e2e-commerce/global-setup.ts',
  globalTeardown: './tests/e2e-commerce/global-teardown.ts',
  timeout: 60_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    browserName: 'chromium',
    serviceWorkers: 'block',
    channel: process.env.STUDIO_TEST_CHROME === 'true' ? 'chrome' : undefined,
  },
  projects: [
    {
      name: 'mock-contract',
      testDir: 'tests/e2e-commerce/specs',
    },
    {
      name: 'sandbox-stripe',
      testDir: 'tests/e2e-commerce/real',
      testMatch: /stripe-sandbox\.spec\.ts/,
    },
    {
      name: 'sandbox-dodo',
      testDir: 'tests/e2e-commerce/real',
      testMatch: /dodo-sandbox\.spec\.ts/,
    },
    {
      name: 'sandbox-waffo',
      testDir: 'tests/e2e-commerce/real',
      testMatch: /waffo-sandbox\.spec\.ts/,
    },
  ],
  webServer: isSandboxOnly
    ? undefined
    : {
        command: `${JSON.stringify(process.execPath)} tests/e2e-commerce/start-server.mjs`,
        env: mockEnv,
        wait: { stdout: /Commerce E2E listening on (?<E2E_COMMERCE_PORT>[0-9]+)/ },
        reuseExistingServer: false,
        timeout: 240_000,
        gracefulShutdown: { signal: 'SIGTERM', timeout: 8_000 },
        stdout: 'pipe',
        stderr: 'pipe',
      },
})

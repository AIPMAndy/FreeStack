import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { bindings } from 'cf/config'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => {
  const {
    E2E_COMMERCE_MOCK: mockFlag,
    E2E_COMMERCE_DB_ID: dbId,
    E2E_COMMERCE_AUTH_SECRET: authSecret,
    E2E_COMMERCE_ORIGIN: origin,
    E2E_COMMERCE_PERSIST_DIR: persistDir,
    E2E_STRIPE_API_KEY: stripeKey,
    E2E_STRIPE_WEBHOOK_SECRET: stripeSecret,
    E2E_DODO_API_KEY: dodoKey,
    E2E_DODO_WEBHOOK_SECRET: dodoSecret,
    E2E_DODO_BUSINESS_ID: dodoBiz,
    E2E_WAFFO_MERCHANT_ID: waffoMerchant,
    E2E_WAFFO_STORE_ID: waffoStore,
    E2E_WAFFO_PRIVATE_KEY: waffoPriv,
    E2E_WAFFO_PUBLIC_KEY: waffoPub,
    E2E_ADMIN_TEST_TOKEN: adminTestToken,
  } = process.env

  if (command !== 'serve' || !dbId || !authSecret || !origin || !persistDir) {
    throw new Error('Start this isolated Commerce E2E fixture through pnpm run test:e2e:commerce:mock.')
  }

  const catalogJson = JSON.stringify({
    defaultProvider: 'stripe',
    products: [
      {
        sku: 'pack-100-stripe',
        kind: 'pack',
        amount: 1000,
        currency: 'USD',
        units: 100,
        provider: 'stripe',
        refs: { stripe: 'price_e2e_pack_100' },
      },
      {
        sku: 'pack-100-dodo',
        kind: 'pack',
        amount: 1000,
        currency: 'USD',
        units: 100,
        provider: 'dodo',
        refs: { dodo: 'pdt_e2e_pack_100' },
      },
      {
        sku: 'pack-100-waffo',
        kind: 'pack',
        amount: 1000,
        currency: 'USD',
        units: 100,
        provider: 'waffo',
        refs: { waffo: 'PRD_E2E_PACK_100' },
      },
      {
        sku: 'pro-monthly-stripe',
        kind: 'subscription',
        interval: 'monthly',
        amount: 2900,
        currency: 'USD',
        units: 500,
        provider: 'stripe',
        refs: { stripe: 'price_e2e_sub_monthly' },
      },
    ],
  })

  return {
    define: {
      __OFFICIAL_DEMO__: false,
      __OFFICIAL_LAUNCH_LINK__: false,
    },
    plugins: [
      tailwindcss(),
      cloudflare({
        persistState: { path: persistDir },
        remoteBindings: false,
        inspectorPort: false,
        viteEnvironment: { name: 'ssr' },
        config(current) {
          const worker = current.worker
          if (!worker || !('name' in worker)) throw new Error('Commerce E2E needs a configured Worker.')
          return {
            worker: {
              name: worker.name,
              entrypoint: mockFlag === '1' ? './tests/e2e-commerce/mock-entry.ts' : './src/commerce/entry.ts',
              compatibilityDate: worker.compatibilityDate,
              compatibilityFlags: worker.compatibilityFlags,
              workersDev: false,
              previewUrls: false,
              assets: worker.assets,
              env: {
                ASSETS: bindings.assets(),
                CF_VERSION_METADATA: bindings.versionMetadata(),
                DEMO_MODE: bindings.text('false'),
                TEST_PROTECTION: bindings.text('false'),
                OFFICIAL_DEMO: bindings.text('false'),
                PUBLIC_AGENT_GUIDE: bindings.text('false'),
                COMMERCE_MODE: bindings.text('test'),
                COMMERCE_ORIGIN: bindings.text(origin),
                COMMERCE_DB: bindings.d1({ id: dbId }),
                COMMERCE_AUTH_SECRET: bindings.text(authSecret),
                COMMERCE_LOCAL_PREVIEW: bindings.text('true'),
                COMMERCE_PASSWORD_AUTH: bindings.text('true'),
                COMMERCE_REDEEM_ENABLED: bindings.text('true'),
                COMMERCE_TEAMS: bindings.text('false'),
                COMMERCE_AGENT: bindings.text('false'),
                COMMERCE_CATALOG: bindings.text(catalogJson),
                STRIPE_ENABLED: bindings.text('true'),
                STRIPE_SECRET_KEY: bindings.text(stripeKey ?? ''),
                STRIPE_WEBHOOK_SECRET: bindings.text(stripeSecret ?? ''),
                DODO_ENABLED: bindings.text('true'),
                DODO_API_KEY: bindings.text(dodoKey ?? ''),
                DODO_WEBHOOK_SECRET: bindings.text(dodoSecret ?? ''),
                DODO_BUSINESS_ID: bindings.text(dodoBiz ?? ''),
                WAFFO_ENABLED: bindings.text('true'),
                WAFFO_MERCHANT_ID: bindings.text(waffoMerchant ?? ''),
                WAFFO_STORE_ID: bindings.text(waffoStore ?? ''),
                WAFFO_PRIVATE_KEY: bindings.text(waffoPriv ?? ''),
                WAFFO_WEBHOOK_PUBLIC_KEY: bindings.text(waffoPub ?? ''),
                A7S_ADMIN_AUTH: bindings.text('account'),
                A7S_OWNER_EMAIL: bindings.text('owner@e2e.local'),
                E2E_COMMERCE_MOCK: bindings.text(mockFlag ?? '0'),
                E2E_WAFFO_PRIVATE_KEY: bindings.text(waffoPriv ?? ''),
                E2E_ADMIN_TEST_TOKEN: bindings.text(adminTestToken ?? ''),
              },
            },
          }
        },
      }),
      {
        name: 'commerce-e2e-listener',
        configureServer(server) {
          const listener = server.httpServer
          if (!listener) throw new Error('Commerce E2E needs a loopback HTTP listener.')
          listener.once('listening', () => {
            const address = listener.address()
            if (!address || typeof address === 'string') throw new Error('Commerce E2E did not bind a TCP port.')
            process.stdout.write(`Commerce E2E listening on ${address.port}\n`)
          })
        },
      },
      tanstackStart(),
      react(),
    ],
  }
})

import { createServerFn } from '@tanstack/react-start'
import { isPaymentChannelCheckoutReady } from '../kernel/payment-channel'
import { getWorkerEnv } from '../kernel/request-env'
import {
  deriveOffersFromCatalogProducts,
  publicPricingConfig,
  type LiveCatalogProductInput,
  type PublicPricingConfig,
} from './pricing-config'

function channelEnabledInEnv(env: Record<string, unknown>, provider: string): boolean {
  return isPaymentChannelCheckoutReady(env, provider)
}

/**
 * Resolves live pricing from the effective server environment (`COMMERCE_CATALOG` with runtime overlays applied).
 * Preserves real billing cadence, merchant localized display copy, and per-offer checkout availability.
 */
export async function resolveLivePricingConfig(env: Record<string, unknown>): Promise<PublicPricingConfig> {
  if (env.OFFICIAL_DEMO === 'true') return publicPricingConfig

  const rawCatalog = typeof env.COMMERCE_CATALOG === 'string' ? env.COMMERCE_CATALOG.trim() : ''
  const capabilities = {
    teams: env.COMMERCE_TEAMS === 'true',
    agentApi: env.COMMERCE_AGENT === 'true',
  }
  if (!rawCatalog) return publicPricingConfig

  try {
    const parsed = JSON.parse(rawCatalog) as { defaultProvider?: string; products?: LiveCatalogProductInput[] }
    if (!Array.isArray(parsed.products) || parsed.products.length === 0) return publicPricingConfig

    const offers = deriveOffersFromCatalogProducts(
      parsed.products,
      typeof parsed.defaultProvider === 'string' ? parsed.defaultProvider : undefined,
      { isChannelEnabled: provider => channelEnabledInEnv(env, provider) },
    )
    if (!offers) return publicPricingConfig

    return {
      catalogConfigured: true,
      capabilities,
      offers,
    }
  } catch {
    return publicPricingConfig
  }
}

export const getLivePricingConfig = createServerFn({ method: 'GET' }).handler(async () =>
  resolveLivePricingConfig(getWorkerEnv()),
)

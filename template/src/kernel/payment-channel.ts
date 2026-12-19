/**
 * Single source of truth for whether a built-in payment channel has both its enable flag
 * and required credentials configured for checkout in the active environment.
 */
export function isPaymentChannelCheckoutReady(
  env: Record<string, unknown>,
  provider: string,
): boolean {
  const mode = env.COMMERCE_MODE === 'live' ? 'live' : env.COMMERCE_MODE === 'test' ? 'test' : null
  if (env.OFFICIAL_DEMO === 'true' || env.MEDIA_OWNER_MODE === 'true' || env.TEST_PROTECTION === 'true') {
    return false
  }
  if (provider === 'waffo') {
    return (
      env.WAFFO_ENABLED === 'true' &&
      Boolean(env.WAFFO_MERCHANT_ID && env.WAFFO_PRIVATE_KEY && env.WAFFO_STORE_ID)
    )
  }
  if (provider === 'dodo') {
    return (
      env.DODO_ENABLED === 'true' &&
      Boolean(env.DODO_API_KEY && env.DODO_WEBHOOK_SECRET && env.DODO_BUSINESS_ID)
    )
  }
  if (provider === 'stripe') {
    const secretKey = typeof env.STRIPE_SECRET_KEY === 'string' ? env.STRIPE_SECRET_KEY : ''
    const webhookSecret = typeof env.STRIPE_WEBHOOK_SECRET === 'string' ? env.STRIPE_WEBHOOK_SECRET : ''
    const expectedPrefix = mode === 'live' ? 'sk_live_' : 'sk_test_'
    return (
      env.STRIPE_ENABLED === 'true' &&
      Boolean(mode) &&
      secretKey.startsWith(expectedPrefix) &&
      webhookSecret.startsWith('whsec_')
    )
  }
  return false
}

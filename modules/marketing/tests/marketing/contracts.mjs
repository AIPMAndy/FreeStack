import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { initAnalytics, recordWaitlistSignup, resetAnalyticsForTest } from '../../src/analytics.ts'
import { marketingCopy } from '../../src/marketing/i18n.ts'
import { parseMarkdownDocument } from '../../src/marketing/markdown.ts'
import {
  computeYearlySavingsPercent,
  derivePricingMetaDescription,
  derivePricingView,
  deriveYearlyMonthlyDisplay,
  hasYearlyOffer,
  parseStrictCurrencyAmount,
  publicPricingConfig,
  resolveYearlyOffer,
} from '../../src/marketing/pricing-config.ts'
import {
  handleWaitlist,
  normalizeEmail,
  normalizeWaitlistSource,
  WAITLIST_SOURCES,
} from '../../src/marketing/waitlist-api.ts'
import {
  D1WaitlistStore,
  defaultMemoryWaitlistStore,
  MemoryWaitlistStore,
} from '../../src/marketing/waitlist-store.ts'
import { resetRateLimitStore } from '../../src/rate-limit.ts'

const origin = 'https://product.example'

function localD1(database) {
  return {
    prepare(sql) {
      const stmt = database.prepare(sql)
      function bound(params) {
        return {
          bind: (...values) => bound(values),
          async first() { return stmt.get(...params) ?? null },
          async run() { return { meta: { changes: Number(stmt.run(...params).changes) } } },
        }
      }
      return bound([])
    },
  }
}

test('markdown parser extracts frontmatter, avoids double escaping, preserves inline code, and blocks XSS', () => {
  const doc = parseMarkdownDocument([
    '---',
    'slug: hello-world',
    'title: "Hello <script>alert(1)</script>"',
    'date: 2026-12-12',
    'lang: zh',
    '---',
    '',
    '## Section One',
    '',
    'Visit [文档](https://example.test/?a=1&b=2), [protocol-relative](//evil.com/phish) and [unsafe](javascript:alert(1)).',
    '',
    '- **Bold** and `*not-italic* & [not-link](https://a.test/?x=1&y=2)`',
    '- <img src=x onerror=alert(1)>',
  ].join('\n'))

  assert.equal(doc.frontmatter.slug, 'hello-world')
  assert.equal(doc.frontmatter.date, '2026-12-12')
  assert.equal(doc.frontmatter.lang, 'zh')
  assert.match(doc.html, /<h2>Section One<\/h2>/)
  assert.match(doc.html, /<strong>Bold<\/strong>/)
  assert.match(doc.html, /href="https:\/\/example\.test\/\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer"/)
  assert.doesNotMatch(doc.html, /href="\/\/evil\.com/i)
  assert.match(doc.html, /<a href="#">protocol-relative<\/a>/)
  assert.doesNotMatch(doc.html, /&amp;amp;/)
  assert.match(
    doc.html,
    /<code>\*not-italic\* &amp; \[not-link\]\(https:\/\/a\.test\/\?x=1&amp;y=2\)<\/code>/,
  )
  assert.doesNotMatch(doc.html, /<em>not-italic<\/em>/)
  assert.doesNotMatch(doc.html, /javascript:/i)
  assert.doesNotMatch(doc.html, /<img\b/i)
  assert.match(doc.html, /&lt;img src=x onerror=alert\(1\)&gt;/)
})

test('marketing copy provides full distinct localization across all 8 locales with accurate pricing claims', () => {
  const english = marketingCopy('en')
  for (const locale of ['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt']) {
    const copy = marketingCopy(locale)
    assert.ok(copy.hero.title.length > 0)
    assert.ok(copy.featuresTitle.length > 0)
    assert.ok(copy.workflowTitle.length > 0)
    assert.ok(copy.faqTitle.length > 0)
    assert.ok(copy.pricing.subscriptionName.length > 0)
    assert.ok(copy.pricing.sampleBadge.length > 0)
    assert.ok(copy.waitlist.submit.length > 0)
    assert.ok(copy.waitlist.storageUnconfigured.length > 0)
    assert.ok(copy.waitlist.storageUnavailable.length > 0)
    assert.ok(copy.footer.privacy.length > 0)

    const allFeatures = [
      ...copy.pricing.subscriptionFeatures,
      ...copy.pricing.creditsFeatures,
      ...copy.pricing.featureFeatures,
    ].join('\n')
    assert.doesNotMatch(allFeatures, /priority rendering|优先调度/i)

    if (locale !== 'en') {
      assert.notEqual(copy.hero.title, english.hero.title, locale)
      assert.notEqual(copy.hero.subtitle, english.hero.subtitle, locale)
      assert.notEqual(copy.featuresTitle, english.featuresTitle, locale)
      assert.notEqual(copy.features[0].title, english.features[0].title, locale)
      assert.notEqual(copy.workflowTitle, english.workflowTitle, locale)
      assert.notEqual(copy.faqTitle, english.faqTitle, locale)
      assert.notEqual(copy.pricing.title, english.pricing.title, locale)
      assert.notEqual(copy.pricing.subscriptionName, english.pricing.subscriptionName, locale)
      assert.notEqual(copy.pricing.creditsName, english.pricing.creditsName, locale)
      assert.notEqual(copy.waitlist.title, english.waitlist.title, locale)
      assert.notEqual(copy.waitlist.submit, english.waitlist.submit, locale)
      assert.notEqual(copy.footer.tagline, english.footer.tagline, locale)
    }
  }

  // Public pricing configuration matches commerce/setup.md illustrative defaults (no fictional yearly SKU!)
  assert.equal(publicPricingConfig.catalogConfigured, false)
  assert.equal(publicPricingConfig.offers.subscription.sku, 'pro-monthly')
  assert.equal(publicPricingConfig.offers.subscription.yearlySku, undefined)
  assert.equal(publicPricingConfig.offers.subscription.priceDisplay, '$9')
  assert.equal(publicPricingConfig.offers.credits.sku, 'credits-100')
  assert.equal(publicPricingConfig.offers.credits.priceDisplay, '$5')
  assert.equal(publicPricingConfig.offers.feature.sku, 'watermark-removal')
  assert.equal(publicPricingConfig.offers.feature.priceDisplay, '$7.50')

  // I13: Derived pricing hides interval toggle when no yearly SKU exists & omits disabled capabilities across all cards
  assert.equal(hasYearlyOffer(publicPricingConfig), false)
  const defaultDerived = derivePricingView(publicPricingConfig, english.pricing, 'en')
  assert.equal(defaultDerived.showIntervalToggle, false)
  assert.equal(defaultDerived.saveBadge, null)
  assert.equal(defaultDerived.creditsName, '100-Credit Pack')
  assert.equal(defaultDerived.subscriptionFeatures.some(line => /team|agent|mcp|rest/i.test(line)), false)
  assert.equal(defaultDerived.creditsFeatures.some(line => /mcp|rest/i.test(line)), false)
  assert.equal(defaultDerived.featureFeatures.some(line => /team/i.test(line)), false)
  assert.doesNotMatch(english.pricing.subscriptionDesc, /team/i)
  assert.doesNotMatch(english.pricing.featureDesc, /team/i)

  const zhCopy = marketingCopy('zh')
  const zhDefault = derivePricingView(publicPricingConfig, zhCopy.pricing, 'zh')
  assert.equal(zhDefault.creditsName, '100 积分包')
  assert.equal(zhDefault.featureFeatures.some(line => /团队/.test(line)), false)
  assert.doesNotMatch(zhCopy.pricing.subscriptionDesc, /团队/)
  assert.doesNotMatch(zhCopy.pricing.featureDesc, /团队/)

  // I13 Codex variant: catalogConfigured=true, credits-500 (500 units @ $5), monthly + credits only (feature hidden), teams & agentApi disabled.
  const twoOfferConfig = {
    catalogConfigured: true,
    capabilities: { teams: false, agentApi: false },
    offers: {
      subscription: { ...publicPricingConfig.offers.subscription, enabled: true },
      credits: { sku: 'credits-500', kind: 'pack', enabled: true, priceDisplay: '$5', units: 500 },
      feature: { ...publicPricingConfig.offers.feature, enabled: false },
    },
  }
  const twoOfferZh = derivePricingView(twoOfferConfig, zhCopy.pricing, 'zh')
  assert.deepEqual(twoOfferZh.visibleOffers, { subscription: true, credits: true, feature: false })
  assert.equal(twoOfferZh.creditsName, '500 积分包')
  assert.match(twoOfferZh.creditsLabel, /500/)
  assert.match(twoOfferZh.creditsFeatures[0], /500/)
  assert.equal(twoOfferZh.subscriptionFeatures.some(line => /团队|Agent|MCP|REST/i.test(line)), false)
  assert.equal(twoOfferZh.creditsFeatures.some(line => /Agent|MCP|REST/i.test(line)), false)

  // Every locale parameterizes creditsName with {units} cleanly AND dynamically drops one-time unlock wording from subtitle when feature is disabled.
  const oneTimeForbidden = {
    en: /one-time/i,
    zh: /一次性/,
    ja: /買い切り/,
    ko: /일회성/,
    de: /einmalige/i,
    fr: /ponctuel|déblocage/i,
    es: /pago único|desbloqueo/i,
    pt: /pagamento único|desbloqueio/i,
  }
  for (const loc of ['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt']) {
    const view = derivePricingView(twoOfferConfig, marketingCopy(loc).pricing, loc)
    assert.match(view.creditsName, /500/, `${loc} creditsName must interpolate 500`)
    assert.doesNotMatch(view.creditsName, /\b100\b/, `${loc} creditsName must not retain stale 100`)
    assert.ok(view.subtitle.length > 0, `${loc} subtitle must be non-empty`)
    assert.doesNotMatch(view.subtitle, oneTimeForbidden[loc], `${loc} subtitle must not mention one-time unlock when feature is disabled`)
  }
  assert.doesNotMatch(derivePricingMetaDescription(twoOfferConfig), /one-time/i)

  // Exact yearly savings computation: (1 - annualTotal / (monthlyPrice * 12)) * 100
  // Annual total is the unambiguous default; sub-monthly figures require explicit yearlyPriceUnit: 'month' (never 93%!).
  assert.equal(computeYearlySavingsPercent({
    sku: 'pro-monthly', kind: 'subscription', priceDisplay: '$10', monthlyPriceAmount: 10,
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '$8', yearlyPriceAmount: 96,
  }), 20)
  assert.equal(computeYearlySavingsPercent({
    sku: 'pro-monthly', kind: 'subscription', priceDisplay: '$9', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceAmount: 90,
  }), 17)
  assert.equal(deriveYearlyMonthlyDisplay({
    sku: 'pro-monthly', kind: 'subscription', priceDisplay: '$9', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceAmount: 90,
  }), '$7.50')
  assert.equal(computeYearlySavingsPercent({
    sku: 'pro-monthly', kind: 'subscription', priceDisplay: '$9', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceAmount: 96,
  }), 11)
  assert.equal(computeYearlySavingsPercent({
    sku: 'pro-monthly', kind: 'subscription', priceDisplay: '$9', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceAmount: 108,
  }), null)
  assert.equal(computeYearlySavingsPercent({
    sku: 'pro-monthly', kind: 'subscription', priceDisplay: '$9', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceAmount: 7.5, yearlyPriceUnit: 'month',
  }), 17)
  assert.equal(computeYearlySavingsPercent({
    sku: 'pro-monthly', kind: 'subscription', priceDisplay: '$9', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '$7.50', yearlyPriceAmount: 7.5,
  }), null, 'Ambiguous sub-monthly yearlyPriceAmount without yearlyPriceUnit: "month" must never produce 93%')
  // R6-7: Display-only `yearlyPriceDisplay` follows the EXACT same unit rules as `yearlyPriceAmount` (default 'year'):
  // - `yearlyPriceDisplay: '$90'` (monthly $9) -> annualTotal=90, monthlyEquivalent=7.5, monthlyDisplay='$7.50', savingsPercent=17 (NEVER '$90 / mo'!)
  // - Ambiguous unitless `yearlyPriceDisplay: '$7.50'` -> returns null & hides yearly toggle
  // - Explicit `yearlyPriceUnit: 'month'` + `yearlyPriceDisplay: '$7.50'` -> annualTotal=90, monthlyEquivalent=7.5, monthlyDisplay='$7.50', savingsPercent=17
  const displayAnnualOffer = {
    sku: 'pro-monthly', kind: 'subscription', enabled: true, priceDisplay: '$9', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '$90', units: 100,
  }
  assert.deepEqual(resolveYearlyOffer(displayAnnualOffer), {
    sku: 'pro-yearly',
    annualTotal: 90,
    monthlyEquivalent: 7.5,
    monthlyDisplay: '$7.50',
    savingsPercent: 17,
  })
  assert.equal(deriveYearlyMonthlyDisplay(displayAnnualOffer), '$7.50')
  assert.equal(computeYearlySavingsPercent(displayAnnualOffer), 17)
  const displayAnnualView = derivePricingView(
    { catalogConfigured: true, capabilities: { teams: false, agentApi: false }, offers: { subscription: displayAnnualOffer } },
    english.pricing,
    'en',
  )
  assert.equal(displayAnnualView.showIntervalToggle, true)
  assert.equal(displayAnnualView.saveBadge, 'Save 17%')
  assert.equal(displayAnnualView.yearlyMonthlyDisplay, '$7.50')
  assert.equal(displayAnnualView.yearlyOffer?.monthlyDisplay, '$7.50')

  // Verify pricing surface renders yearly price strictly via `yearlyOffer.monthlyDisplay` (never raw `yearlyPriceDisplay` next to `/ mo`).
  const pricingRouteSource = readFileSync(new URL('../../src/routes/pricing.tsx', import.meta.url), 'utf8')
  const pricingBlockSource = readFileSync(new URL('../../src/blocks/pricing.tsx', import.meta.url), 'utf8')
  assert.match(pricingBlockSource, /yearlyOffer\.monthlyDisplay/)
  assert.doesNotMatch(pricingRouteSource + '\n' + pricingBlockSource, /yearlyPriceDisplay/)

  // Unitless sub-monthly `yearlyPriceDisplay: '$7.50'` is rejected identically to unitless `yearlyPriceAmount: 7.5`.
  const unitlessDisplayOffer = {
    sku: 'pro-monthly', kind: 'subscription', enabled: true, priceDisplay: '$9',
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '$7.50',
  }
  assert.equal(resolveYearlyOffer(unitlessDisplayOffer), null)
  assert.equal(computeYearlySavingsPercent(unitlessDisplayOffer), null)
  assert.equal(hasYearlyOffer({ catalogConfigured: true, capabilities: { teams: false, agentApi: false }, offers: { subscription: unitlessDisplayOffer } }), false)

  // Explicit `yearlyPriceUnit: 'month'` with `yearlyPriceDisplay: '$7.50'` resolves unambiguously to $7.50/mo & Save 17%.
  const explicitMonthlyDisplayOffer = {
    sku: 'pro-monthly', kind: 'subscription', enabled: true, priceDisplay: '$9',
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '$7.50', yearlyPriceUnit: 'month',
  }
  assert.deepEqual(resolveYearlyOffer(explicitMonthlyDisplayOffer), {
    sku: 'pro-yearly',
    annualTotal: 90,
    monthlyEquivalent: 7.5,
    monthlyDisplay: '$7.50',
    savingsPercent: 17,
  })
  assert.equal(computeYearlySavingsPercent(explicitMonthlyDisplayOffer), 17)
  assert.equal(deriveYearlyMonthlyDisplay(explicitMonthlyDisplayOffer), '$7.50')

  // Both `yearlyPriceAmount: 90` and `yearlyPriceDisplay: '$90'` also yield `$7.50` (never `$90 / mo`).
  assert.equal(resolveYearlyOffer({ ...displayAnnualOffer, yearlyPriceAmount: 90 })?.monthlyDisplay, '$7.50')

  // R7-4: Strict currency parser distinguishes decimal separators vs thousands separators (EU comma decimals, EN thousands, rejects ambiguous strings).
  assert.deepEqual(parseStrictCurrencyAmount('9,00 €'), { amount: 9, decimalSeparator: ',' })
  assert.deepEqual(parseStrictCurrencyAmount('90,00 €'), { amount: 90, decimalSeparator: ',' })
  assert.deepEqual(parseStrictCurrencyAmount('7,50 €'), { amount: 7.5, decimalSeparator: ',' })
  assert.deepEqual(parseStrictCurrencyAmount('1.200,50 €'), { amount: 1200.5, decimalSeparator: ',' })
  assert.deepEqual(parseStrictCurrencyAmount('$1,200'), { amount: 1200, decimalSeparator: '.' })
  assert.deepEqual(parseStrictCurrencyAmount('$1,200.50'), { amount: 1200.5, decimalSeparator: '.' })
  assert.equal(parseStrictCurrencyAmount('1,23,45 €'), null)
  assert.equal(parseStrictCurrencyAmount('90,000,0'), null)
  assert.equal(parseStrictCurrencyAmount('12.345'), null)
  assert.equal(parseStrictCurrencyAmount('$90 / 12'), null)
  assert.equal(parseStrictCurrencyAmount('-$90'), null)

  // R7-4 Case 1: EU comma-decimal annual total `90,00 €` with monthly `9,00 €` -> 7,50 € / mo & Save 17% (NEVER 750 €!)
  const euAnnualOffer = {
    sku: 'pro-monthly', kind: 'subscription', enabled: true, priceDisplay: '9,00 €', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '90,00 €', units: 100,
  }
  assert.deepEqual(resolveYearlyOffer(euAnnualOffer), {
    sku: 'pro-yearly',
    annualTotal: 90,
    monthlyEquivalent: 7.5,
    monthlyDisplay: '7,50 €',
    savingsPercent: 17,
  })
  const euAnnualView = derivePricingView(
    { catalogConfigured: true, capabilities: { teams: false, agentApi: false }, offers: { subscription: euAnnualOffer } },
    english.pricing,
    'en',
  )
  assert.equal(euAnnualView.showIntervalToggle, true)
  assert.equal(euAnnualView.saveBadge, 'Save 17%')
  assert.equal(euAnnualView.yearlyMonthlyDisplay, '7,50 €')

  // R7-4 Case 2: EU comma-decimal with explicit `yearlyPriceUnit: 'month'` (`7,50 €`) -> annualTotal=90, 7,50 € / mo & Save 17%
  const euExplicitMonthOffer = {
    sku: 'pro-monthly', kind: 'subscription', enabled: true, priceDisplay: '9,00 €', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '7,50 €', yearlyPriceUnit: 'month', units: 100,
  }
  assert.deepEqual(resolveYearlyOffer(euExplicitMonthOffer), {
    sku: 'pro-yearly',
    annualTotal: 90,
    monthlyEquivalent: 7.5,
    monthlyDisplay: '7,50 €',
    savingsPercent: 17,
  })

  // R7-4 Case 3: EU comma-decimal `7,50 €` omitting unit (monthly 9) -> null & hides yearly toggle
  const euUnitlessOffer = {
    sku: 'pro-monthly', kind: 'subscription', enabled: true, priceDisplay: '9,00 €', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '7,50 €', units: 100,
  }
  assert.equal(resolveYearlyOffer(euUnitlessOffer), null)
  assert.equal(hasYearlyOffer({ catalogConfigured: true, capabilities: { teams: false, agentApi: false }, offers: { subscription: euUnitlessOffer } }), false)

  // R7-4 Case 4: English comma-thousands `$1,200` (monthly `$120`) -> annualTotal=1200, monthlyEquivalent=100, Save 17%
  const enThousandsOffer = {
    sku: 'pro-monthly', kind: 'subscription', enabled: true, priceDisplay: '$120',
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '$1,200', units: 100,
  }
  assert.deepEqual(resolveYearlyOffer(enThousandsOffer), {
    sku: 'pro-yearly',
    annualTotal: 1200,
    monthlyEquivalent: 100,
    monthlyDisplay: '$100',
    savingsPercent: 17,
  })

  // R7-4 Case 5: Ambiguous `'1,23,45 €'` -> returns null & hides yearly toggle
  const ambiguousEuroOffer = {
    sku: 'pro-monthly', kind: 'subscription', enabled: true, priceDisplay: '9,00 €', monthlyPriceAmount: 9,
    yearlySku: 'pro-yearly', yearlyPriceDisplay: '1,23,45 €', units: 100,
  }
  assert.equal(resolveYearlyOffer(ambiguousEuroOffer), null)
  assert.equal(hasYearlyOffer({ catalogConfigured: true, capabilities: { teams: false, agentApi: false }, offers: { subscription: ambiguousEuroOffer } }), false)

  // R5-10: Single authoritative yearly resolver hides yearly toggle & SKU link when yearlyPriceAmount is ambiguous (7.5 without unit)
  const ambiguousYearlyConfig = {
    catalogConfigured: true,
    capabilities: { teams: false, agentApi: false },
    offers: {
      subscription: {
        sku: 'pro-monthly',
        kind: 'subscription',
        enabled: true,
        priceDisplay: '$9',
        monthlyPriceAmount: 9,
        yearlySku: 'pro-yearly',
        yearlyPriceAmount: 7.5,
        units: 100,
      },
    },
  }
  assert.equal(resolveYearlyOffer(ambiguousYearlyConfig.offers.subscription), null)
  assert.equal(hasYearlyOffer(ambiguousYearlyConfig), false)
  const ambiguousDerived = derivePricingView(ambiguousYearlyConfig, english.pricing, 'en')
  assert.equal(ambiguousDerived.showIntervalToggle, false)
  assert.equal(ambiguousDerived.yearlyOffer, null)
  assert.equal(ambiguousDerived.yearlyMonthlyDisplay, null)
  assert.equal(ambiguousDerived.saveBadge, null)

  // R5-10: Zero visible offers (`offers = {}`) must render neutral empty-state subtitle across all 8 locales
  // without advertising subscriptions, credit packs, or one-time unlocks, plus neutral meta description.
  const emptyOffersConfig = {
    catalogConfigured: true,
    capabilities: { teams: false, agentApi: false },
    offers: {},
  }
  assert.equal(derivePricingMetaDescription(emptyOffersConfig), 'No active pricing plans are currently listed.')
  const emptyForbidden = {
    en: /subscription|recurring credits|credit packs|one-time/i,
    zh: /订阅|积分包|一次性/,
    ja: /クレジットパック|定期クレジット|買い切り/,
    ko: /크레딧 구독|크레딧 팩|일회성/,
    de: /Guthaben-Abo|Guthabenpakete|einmalige/i,
    fr: /crédits récurrents|pack à la demande|déblocage/i,
    es: /créditos recurrentes|paquetes prepago|pago único/i,
    pt: /créditos recorrentes|pacotes sob demanda|pagamento único/i,
  }
  for (const loc of ['en', 'zh', 'ja', 'ko', 'de', 'fr', 'es', 'pt']) {
    const emptyView = derivePricingView(emptyOffersConfig, marketingCopy(loc).pricing, loc)
    assert.deepEqual(emptyView.visibleOffers, { subscription: false, credits: false, feature: false })
    assert.ok(emptyView.subtitle.length > 0, `${loc} empty subtitle must be non-empty`)
    assert.doesNotMatch(emptyView.subtitle, emptyForbidden[loc], `${loc} empty subtitle must be neutral`)
  }

  // When a yearly SKU, custom credit amount, and teams/agentApi are explicitly enabled, derived view adapts accurately
  const customConfig = {
    catalogConfigured: true,
    capabilities: { teams: true, agentApi: true },
    offers: {
      subscription: {
        ...publicPricingConfig.offers.subscription,
        priceDisplay: '$10',
        monthlyPriceAmount: 10,
        units: 250,
        yearlySku: 'pro-yearly',
        yearlyPriceDisplay: '$8',
        yearlyPriceAmount: 96,
      },
      credits: {
        ...publicPricingConfig.offers.credits,
        sku: 'credits-500',
        units: 500,
      },
      feature: publicPricingConfig.offers.feature,
    },
  }
  assert.equal(hasYearlyOffer(customConfig), true)
  const customDerived = derivePricingView(customConfig, english.pricing, 'en')
  assert.equal(customDerived.showIntervalToggle, true)
  assert.equal(customDerived.yearlySavingsPercent, 20)
  assert.equal(customDerived.saveBadge, 'Save 20%')
  assert.match(customDerived.subscriptionFeatures[0], /250/)
  assert.equal(customDerived.creditsName, '500-Credit Pack')
  assert.match(customDerived.creditsLabel, /500/)
  assert.match(customDerived.creditsFeatures[0], /500/)
  assert.equal(customDerived.subscriptionFeatures.some(line => /team/i.test(line)), true)
  assert.equal(customDerived.subscriptionFeatures.some(line => /agent|mcp/i.test(line)), true)
  assert.equal(customDerived.creditsFeatures.some(line => /mcp/i.test(line)), true)
})

test('waitlist API validates strict emails, persists to D1, refuses silent fallback on DB errors, and limits memory mode to local preview', async t => {
  resetRateLimitStore()
  defaultMemoryWaitlistStore.clear()
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(readFileSync(new URL('../../marketing/migrations/0001_waitlist.sql', import.meta.url), 'utf8'))
  const d1 = localD1(db)
  const d1Store = new D1WaitlistStore(d1)

  // Strict email validation (M9)
  assert.equal(normalizeEmail('  User+alias@Example.COM  '), 'user+alias@example.com')
  assert.equal(normalizeEmail('first.last+tag@sub.example.test'), 'first.last+tag@sub.example.test')
  for (const invalid of [
    'not-an-email',
    '.a@example.test',
    'b.@example.test',
    'a..b@example.test',
    'a@b',
    `${'a'.repeat(65)}@example.test`,
    `${'a'.repeat(245)}@example.test`,
  ]) {
    assert.equal(normalizeEmail(invalid), null, invalid)
  }

  // Allowlisted source normalization (I8)
  for (const source of WAITLIST_SOURCES) {
    assert.equal(normalizeWaitlistSource(source), source)
  }
  assert.equal(normalizeWaitlistSource('arbitrary-untrusted-source'), 'waitlist')
  assert.equal(normalizeWaitlistSource('  PRO-MONTHLY '), 'pro-monthly')

  const post = (body, extraHeaders = {}, env = {}, requestOrigin = origin, options = undefined) => handleWaitlist(
    new Request(requestOrigin + '/api/marketing/waitlist', {
      method: 'POST',
      headers: {
        Origin: requestOrigin,
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.10',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    }),
    env,
    new URL(requestOrigin + '/api/marketing/waitlist'),
    options,
  )

  // Cross-origin blocked
  const crossOrigin = await post({ email: 'a@example.com' }, { Origin: 'https://evil.example' }, { WAITLIST_DB: d1 })
  assert.equal(crossOrigin.status, 403)

  // Invalid email blocked
  const invalid = await post({ email: '.leadingdot@example.test' }, {}, { WAITLIST_DB: d1 })
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error, 'invalid_email')

  // Production without DB binding fails explicitly with 503 waitlist_storage_unconfigured (I7)
  const unconfigured = await post({ email: 'prod@example.com' }, { 'CF-Connecting-IP': '203.0.113.11' }, {})
  assert.equal(unconfigured.status, 503)
  assert.deepEqual(await unconfigured.json(), { error: 'waitlist_storage_unconfigured' })
  assert.equal(await defaultMemoryWaitlistStore.count(), 0)

  // Bound D1 write failure NEVER falls back to memory or returns 201 (I7)
  const brokenD1 = {
    prepare() {
      return {
        bind() { return this },
        async first() { throw new Error('D1_ERROR: disk full') },
        async run() { throw new Error('D1_ERROR: table starter_marketing_waitlist missing') },
      }
    },
  }
  const origError = console.error
  const logged = []
  console.error = (...args) => logged.push(args)
  try {
    const failedWrite = await post(
      { email: 'cannot-lose@example.com', source: 'pricing' },
      { 'CF-Connecting-IP': '203.0.113.12' },
      { WAITLIST_DB: brokenD1 },
    )
    assert.equal(failedWrite.status, 503)
    assert.equal(failedWrite.headers.get('Retry-After'), '5')
    assert.deepEqual(await failedWrite.json(), { error: 'waitlist_storage_unavailable' })
    assert.equal(await defaultMemoryWaitlistStore.count(), 0)
    assert.equal(logged.length, 1)
    assert.equal(JSON.stringify(logged).includes('cannot-lose@example.com'), false)
  } finally {
    console.error = origError
  }

  // Local loopback preview without DB uses memory_preview explicitly
  const localPreview = await post(
    { email: 'local@example.com', source: 'pro-monthly' },
    { 'CF-Connecting-IP': '127.0.0.1' },
    {},
    'http://localhost:5173',
  )
  assert.equal(localPreview.status, 201)
  assert.deepEqual(await localPreview.json(), {
    ok: true,
    status: 'subscribed',
    source: 'pro-monthly',
    storage: 'memory_preview',
  })
  assert.equal(await defaultMemoryWaitlistStore.count(), 1)

  // Normal D1 persistence + deduplication
  const first = await post(
    { email: 'Founder+launch@Example.com', source: 'pricing', locale: 'zh' },
    { 'CF-Connecting-IP': '203.0.113.13' },
    { WAITLIST_DB: d1 },
  )
  assert.equal(first.status, 201)
  assert.deepEqual(await first.json(), { ok: true, status: 'subscribed', source: 'pricing', storage: 'd1' })
  assert.equal(await d1Store.count(), 1)

  const duplicate = await post(
    { email: 'founder+launch@example.com' },
    { 'CF-Connecting-IP': '203.0.113.13' },
    { WAITLIST_DB: d1 },
  )
  assert.equal(duplicate.status, 200)
  assert.deepEqual(await duplicate.json(), { ok: true, status: 'already_subscribed', source: 'waitlist', storage: 'd1' })
  assert.equal(await d1Store.count(), 1)

  // Waitlist stays frictionless even when Turnstile bindings are configured on the Worker
  // (Turnstile focuses on account sign-up and sign-in routes, not /waitlist).
  const waitlistSource = readFileSync(new URL('../../src/routes/waitlist.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(waitlistSource, /TurnstileWidget/, '/waitlist route must stay frictionless without Turnstile')
  const withTurnstileEnv = await post(
    { email: 'frictionless-waitlist@example.com', source: 'waitlist' },
    { 'CF-Connecting-IP': '203.0.113.14' },
    {
      WAITLIST_DB: d1,
      TURNSTILE_SITE_KEY: '0x4AAAAAA_site',
      TURNSTILE_SECRET_KEY: '0x4AAAAAA_secret',
      TURNSTILE_HOSTNAMES: 'demo.example',
    },
  )
  assert.equal(withTurnstileEnv.status, 201)
  assert.deepEqual(await withTurnstileEnv.json(), { ok: true, status: 'subscribed', source: 'waitlist', storage: 'd1' })

  // Rate limit check (2 allowed, 3rd returns 429 + Retry-After)
  resetRateLimitStore()
  const memStore = new MemoryWaitlistStore()
  const env = { RATE_LIMIT_WAITLIST_MAX: '2', RATE_LIMIT_WAITLIST_WINDOW: '60' }
  const r1 = await post({ email: 'one@example.com' }, { 'CF-Connecting-IP': '198.51.100.2' }, env, origin, { store: memStore })
  const r2 = await post({ email: 'two@example.com' }, { 'CF-Connecting-IP': '198.51.100.2' }, env, origin, { store: memStore })
  const r3 = await post({ email: 'three@example.com' }, { 'CF-Connecting-IP': '198.51.100.2' }, env, origin, { store: memStore })
  assert.equal(r1.status, 201)
  assert.equal(r2.status, 201)
  assert.equal(r3.status, 429)
  assert.ok(Number(r3.headers.get('Retry-After')) >= 1)
})

test('direct /waitlist analytics initializes A7s Analytics and emits waitlist_signup only on confirmed new signups', async t => {
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  t.after(() => {
    resetAnalyticsForTest()
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  })

  function mountFakeDom({ skipped = false } = {}) {
    const scripts = []
    const storage = new Map(skipped ? [['starter.analyticsSkipped', 'true']] : [])
    const fakeWindow = {
      sessionStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, val) => storage.set(key, String(val)),
      },
    }
    const fakeDocument = {
      head: {
        append(node) {
          node.isConnected = true
          scripts.push(node)
        },
      },
      createElement(tag) {
        return {
          tagName: tag.toUpperCase(),
          dataset: {},
          isConnected: false,
          addEventListener() {},
          remove() {
            this.isConnected = false
            const idx = scripts.indexOf(this)
            if (idx >= 0) scripts.splice(idx, 1)
          },
        }
      },
      querySelector(selector) {
        if (selector.includes('data-starter-a7s')) {
          return scripts.find(s => s.isConnected && 'starterA7s' in s.dataset) ?? null
        }
        return null
      },
    }
    globalThis.window = fakeWindow
    globalThis.document = fakeDocument
    resetAnalyticsForTest()
    return { scripts, fakeWindow }
  }

  // 1. Direct entry to /waitlist with authorized analytics initializes tracker & queues new signup once
  const dom1 = mountFakeDom()
  const configFetcher = async () => Response.json({
    analytics: { siteKey: 's_demo_waitlist', cookieless: true },
  })
  const initialized = await initAnalytics({ fetcher: configFetcher })
  assert.equal(initialized?.siteKey, 's_demo_waitlist')
  assert.equal(dom1.scripts.length, 1)

  // Second call is idempotent (no duplicate script injection)
  assert.equal(await initAnalytics({ fetcher: configFetcher }), null)
  assert.equal(dom1.scripts.length, 1)

  // New subscription emits normalized source
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(readFileSync(new URL('../../marketing/migrations/0001_waitlist.sql', import.meta.url), 'utf8'))
  const d1 = localD1(db)

  const sendWaitlist = async (email, source, env) => {
    const res = await handleWaitlist(
      new Request(origin + '/api/marketing/waitlist', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.40' },
        body: JSON.stringify({ email, source, locale: 'en' }),
      }),
      env,
      new URL(origin + '/api/marketing/waitlist'),
    )
    const data = await res.json()
    if (res.ok && data.ok && data.status === 'subscribed') {
      recordWaitlistSignup(normalizeWaitlistSource(data.source ?? source))
    }
    return { res, data }
  }

  const created = await sendWaitlist('direct@example.com', 'pro-monthly', { WAITLIST_DB: d1 })
  assert.equal(created.res.status, 201)
  assert.deepEqual(dom1.fakeWindow.a7s?.q, [['waitlist_signup', { source: 'pro-monthly' }]])

  // 2. Duplicate submission does NOT emit another waitlist_signup event
  const dup = await sendWaitlist('direct@example.com', 'pro-monthly', { WAITLIST_DB: d1 })
  assert.equal(dup.res.status, 200)
  assert.equal(dup.data.status, 'already_subscribed')
  assert.equal(dom1.fakeWindow.a7s?.q?.length, 1)

  // 3. Storage write failure does NOT emit waitlist_signup event
  const broken = {
    prepare() {
      return { bind() { return this }, async first() { throw new Error('fail') }, async run() { throw new Error('fail') } }
    },
  }
  const origError = console.error
  console.error = () => {}
  try {
    const failed = await sendWaitlist('failed@example.com', 'pricing', { WAITLIST_DB: broken })
    assert.equal(failed.res.status, 503)
    assert.equal(dom1.fakeWindow.a7s?.q?.length, 1)
  } finally {
    console.error = origError
  }

  // 4. Analytics disabled by site config (analytics: null) does not mount or record
  const domDisabled = mountFakeDom()
  assert.equal(await initAnalytics({ fetcher: async () => Response.json({ analytics: null }) }), null)
  assert.equal(domDisabled.scripts.length, 0)
  assert.equal(recordWaitlistSignup('waitlist'), false)

  // 5. Analytics skipped in sessionStorage does not mount or record
  const domSkipped = mountFakeDom({ skipped: true })
  assert.equal(await initAnalytics({ fetcher: configFetcher }), null)
  assert.equal(domSkipped.scripts.length, 0)
  assert.equal(recordWaitlistSignup('waitlist'), false)
})

test('waitlist.list enforces admin.waitlist.export capability before revealing raw emails and records audit', async () => {
  const { marketingAdminOperations } = await import('../../src/marketing/admin-operations.ts')
  const { defaultMemoryWaitlistStore } = await import('../../src/marketing/waitlist-store.ts')
  await defaultMemoryWaitlistStore.subscribe({
    email: 'vip-lead@example.com',
    emailHash: 'hash-vip-lead',
    source: 'landing',
    locale: 'en',
    createdAt: Date.now(),
  })

  const listOp = marketingAdminOperations.find(op => op.id === 'waitlist.list')
  assert.ok(listOp)
  assert.equal(listOp.mcpName, 'waitlist_list')

  const auditRows = []
  const sampleRow = {
    email: 'vip-lead@example.com',
    emailHash: 'hash-vip-lead',
    source: 'landing',
    locale: 'en',
    createdAt: Date.now(),
  }
  const fakeDb = {
    prepare(query) {
      const exec = {
        async run() {
          if (query.includes('starter_admin_audit')) auditRows.push(query)
          return { meta: { changes: 1 } }
        },
        async first() {
          if (query.includes('COUNT(*) AS total')) return { total: 1 }
          return null
        },
        async all() {
          if (query.includes('FROM starter_marketing_waitlist')) return { results: [sampleRow] }
          return { results: [] }
        },
      }
      return {
        bind() {
          return exec
        },
        ...exec,
      }
    },
    async batch() { return [] },
  }

  // Without admin.waitlist.export -> revealEmail: true MUST still return masked emails and write zero reveal audits.
  const readOnlyRes = await listOp.parseAndRun(
    { revealEmail: true },
    {
      principal: {
        kind: 'human_rbac',
        actorId: 'rbac:viewer',
        userId: 'u-viewer',
        roles: ['viewer'],
        capabilities: new Set(['admin.waitlist.read']),
        authMethod: 'account_session',
        isEnvOwner: false,
      },
      env: {},
      db: fakeDb,
      waitlistDb: null,
      mediaDb: null,
      environment: 'test',
      channel: 'web',
      nowEpoch: Math.floor(Date.now() / 1000),
    },
  )
  assert.equal(readOnlyRes.output.items.length, 1)
  assert.equal(readOnlyRes.output.items[0].email, 'vi***@example.com')
  assert.equal(auditRows.length, 0)

  // With admin.waitlist.export -> revealEmail: true returns unmasked email and writes an audit record.
  const exportRes = await listOp.parseAndRun(
    { revealEmail: true },
    {
      principal: {
        kind: 'human_rbac',
        actorId: 'rbac:exporter',
        userId: 'u-exporter',
        roles: ['exporter'],
        capabilities: new Set(['admin.waitlist.read', 'admin.waitlist.export']),
        authMethod: 'account_session',
        isEnvOwner: false,
      },
      env: {},
      db: fakeDb,
      waitlistDb: null,
      mediaDb: null,
      environment: 'test',
      channel: 'web',
      nowEpoch: Math.floor(Date.now() / 1000),
    },
  )
  assert.equal(exportRes.output.items.length, 1)
  assert.equal(exportRes.output.items[0].email, 'vip-lead@example.com')
  assert.equal(auditRows.length, 1)
})

test('GFM markdown parser renders tables, ordered lists, safe images, hr, strikethrough, TOC, and CJK reading minutes', () => {
  const doc = parseMarkdownDocument([
    '---',
    'slug: gfm-showcase',
    'title: "GFM Showcase"',
    'lang: zh',
    '---',
    '',
    '## 架构概览',
    '',
    '这是一段包含 ~~旧方案~~ 与 ![架构图](/sample/poster.jpg) 和 ![恶意](javascript:alert(1)) 的中文介绍。',
    '',
    '### 对比表格',
    '',
    '| 项目 | 状态 | 备注 |',
    '| :--- | :---: | ---: |',
    '| 表格 | 支持 | 对齐 |',
    '',
    '1. 第一步',
    '2. 第二步',
    '',
    '---',
  ].join('\n'), { headingIds: true })

  assert.equal(doc.toc.length, 2)
  assert.equal(doc.toc[0].level, 2)
  assert.equal(doc.toc[1].level, 3)
  assert.match(doc.html, /<h2 id="[^"]+">架构概览<\/h2>/)
  assert.match(doc.html, /<h3 id="[^"]+">对比表格<\/h3>/)
  assert.match(doc.html, /<del>旧方案<\/del>/)
  assert.match(doc.html, /<img src="\/sample\/poster\.jpg" alt="架构图"/)
  assert.doesNotMatch(doc.html, /javascript:/i)
  assert.match(doc.html, /<div class="mkt-table-wrap"><table><thead>/)
  assert.match(doc.html, /<ol><li>第一步<\/li><li>第二步<\/li><\/ol>/)
  assert.match(doc.html, /<hr \/>/)
  assert.ok(doc.readingMinutes >= 1)
})

test('dual-source locale truth table keeps card and detail selection identical across en/zh and lifecycle states', async () => {
  const {
    buildSlugLocaleCandidates,
    resolveBestLocaleVariant,
    normalizeBlogLocale,
    parseBlogLocale,
  } = await import('../../src/marketing/blog-merge.ts')

  const item = (lang, status, title, source) => ({ lang, status, title, source })
  const staticEn = item('en', 'published', 'Static EN', 'static')
  const d1ZhOld = item('zh', 'published', '中文旧稿', 'd1')

  // Step 1 candidates for one shared slug.
  const candidates = buildSlugLocaleCandidates([staticEn], [d1ZhOld])
  const forZh = resolveBestLocaleVariant(candidates.publicCandidates, 'zh', 'en')
  const forEn = resolveBestLocaleVariant(candidates.publicCandidates, 'en', 'en')
  assert.equal(forZh.title, '中文旧稿')
  assert.equal(forEn.title, 'Static EN')
  assert.deepEqual(candidates.publicLocales, ['en', 'zh'])

  // Draft D1 override never unpublishes same-locale static post publicly, but shows in preview.
  const draftOverride = buildSlugLocaleCandidates(
    [staticEn],
    [item('en', 'draft', 'Draft EN', 'd1')],
    { allowDraftPreview: true },
  )
  assert.equal(draftOverride.publicCandidates[0].title, 'Static EN')
  assert.equal(draftOverride.previewCandidates[0].title, 'Draft EN')

  const draftOnlyNoStatic = buildSlugLocaleCandidates([], [item('zh', 'draft', '未发布草稿', 'd1')])
  assert.equal(draftOnlyNoStatic.publicCandidates.length, 0)

  // Archived tombstone suppresses static resurrection for that locale and hides whole slug when no variant remains.
  const archivedTombstone = buildSlugLocaleCandidates(
    [staticEn],
    [item('en', 'archived', 'Archived EN', 'd1')],
  )
  assert.equal(archivedTombstone.publicCandidates.length, 0)
  assert.deepEqual(archivedTombstone.publicLocales, [])

  const publishedOverride = buildSlugLocaleCandidates(
    [staticEn],
    [item('en', 'published', 'Published D1 EN', 'd1')],
  )
  assert.equal(publishedOverride.publicCandidates[0].title, 'Published D1 EN')

  // Deterministic locale priority never falls back by timestamp/insertion order.
  const pool = [
    { lang: 'fr', title: 'FR' },
    { lang: 'de', title: 'DE' },
  ]
  assert.equal(resolveBestLocaleVariant(pool, 'ja', 'zh')?.title, 'DE')
  assert.equal(parseBlogLocale('ZH-cn'), 'zh')
  assert.equal(parseBlogLocale('xx'), undefined)
  assert.equal(normalizeBlogLocale('unknown'), 'en')
})

test('live pricing preserves real billing cadence, currency decimals, localized display copy and channel availability', async () => {
  const { deriveOffersFromCatalogProducts, cadenceSuffix, formatMinorCurrency } = await import('../../src/marketing/pricing-config.ts')
  const { marketingCopy } = await import('../../src/marketing/i18n.ts')
  const copyEn = marketingCopy('en').pricing
  const copyZh = marketingCopy('zh').pricing

  const yearOnly = deriveOffersFromCatalogProducts([
    { sku: 'pro-yearly', kind: 'subscription', amount: 9900, currency: 'USD', units: 1200, interval: 'yearly', provider: 'waffo', refs: { waffo: 'PROD_1' } },
  ], 'waffo', { isChannelEnabled: p => p === 'waffo' })
  assert.equal(yearOnly.subscription.cadence, 'yearly')
  assert.equal(yearOnly.subscription.yearlySku, undefined)
  assert.equal(cadenceSuffix(yearOnly.subscription.cadence, copyEn), copyEn.perYear)
  assert.notEqual(cadenceSuffix(yearOnly.subscription.cadence, copyEn), copyEn.perMonth)

  const weekly = deriveOffersFromCatalogProducts([
    { sku: 'pass-weekly', kind: 'subscription', amount: 900, currency: 'USD', units: 50, interval: 'weekly' },
  ], undefined)
  assert.equal(cadenceSuffix(weekly.subscription.cadence, copyEn), copyEn.perWeek)

  const quarterly = deriveOffersFromCatalogProducts([
    { sku: 'team-quarterly', kind: 'subscription', amount: 3000, currency: 'USD', units: 300, interval: 'quarterly' },
  ], undefined)
  assert.equal(cadenceSuffix(quarterly.subscription.cadence, copyZh), copyZh.perQuarter)
  assert.equal(cadenceSuffix('monthly', copyEn), copyEn.perMonth)

  // Localized display copy + unavailable channel gating.
  const localized = deriveOffersFromCatalogProducts([
    {
      sku: 'custom-domain', kind: 'feature', amount: 1500, currency: 'USD', units: 0,
      display: { en: { name: 'Custom Domain', description: 'Connect your own domain', features: ['One domain', 'SSL included'] }, zh: { name: '自定义域名', description: '绑定专属域名' } },
    },
  ], 'stripe', { isChannelEnabled: () => false })
  assert.equal(localized.feature.available, false)
  assert.equal(localized.feature.display.zh.name, '自定义域名')
  assert.deepEqual(localized.feature.display.en.features, ['One domain', 'SSL included'])
  assert.equal(cadenceSuffix(undefined, copyZh), copyZh.perMonth)

  // Zero-decimal currencies (JPY) must not divide by 100 wrongly.
  const jpy = formatMinorCurrency(1000, 'JPY', 'en')
  assert.match(jpy, /1,000/)
  assert.doesNotMatch(jpy, /\.00/)
})

test('markdown blocks backslash pseudo-relative links and parses pipes inside inline code without corrupting tables', async () => {
  const { renderMarkdown } = await import('../../src/marketing/markdown.ts')
  const html = renderMarkdown([
    '[external](/\\evil.example) and [ok](/safe/page)',
    '',
    '![bad](/\\evil.example/img.png)',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| code | `a|b` |',
  ].join('\n'))
  assert.doesNotMatch(html, /evil\.example/)
  assert.match(html, /href="#"[^>]*>external<\/a>/)
  assert.match(html, /href="\/safe\/page"[^>]*>ok<\/a>/)
  const bodyRow = html.match(/<tbody><tr>(.*?)<\/tr><\/tbody>/)?.[1] ?? ''
  assert.equal((bodyRow.match(/<td/g) ?? []).length, 2)
  assert.match(bodyRow, /<code>a\|b<\/code>/)
})

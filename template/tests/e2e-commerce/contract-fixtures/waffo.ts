function formatDecimal(minorAmount: number, currency: string): string {
  const places = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  return (minorAmount / 10 ** places).toFixed(places)
}

export function buildWaffoOrderCompletedData(input: {
  orderId: string
  proof: string
  accountId: string
  productRef: string
  sku: string
  paymentRef: string
  minorAmount: number
  currency: string
}) {
  const dec = formatDecimal(input.minorAmount, input.currency)
  return {
    orderId: `ORD_${input.orderId}`,
    orderMerchantExternalId: input.orderId,
    merchantProvidedBuyerIdentity: input.accountId,
    paymentId: input.paymentRef,
    paymentStatus: 'succeeded',
    currency: input.currency,
    chargedAmount: dec,
    subtotal: dec,
    total: dec,
    taxAmount: formatDecimal(0, input.currency),
    listPrice: {
      subtotal: dec,
      total: dec,
      listTotal: dec,
      discountAmount: formatDecimal(0, input.currency),
      taxAmount: formatDecimal(0, input.currency),
    },
    orderMetadata: {
      starter_order: input.orderId,
      starter_proof: input.proof,
      starter_product: input.productRef,
    },
    productMetadata: {
      starter_sku: input.sku,
    },
    receiptUrl: `https://waffo.ai/receipts/${input.paymentRef}`,
  }
}

export function buildWaffoChargebackData(input: {
  paymentRef: string
  disputeRef: string
  status: string
  disputedMinor: number
  currency: string
  lifeCycle?: string
  orderId?: string
}) {
  return {
    paymentId: input.paymentRef,
    currency: input.currency,
    orderId: input.orderId ? `ORD_${input.orderId}` : undefined,
    chargeback: {
      chargebackId: input.disputeRef,
      status: input.status,
      lifeCycle: input.lifeCycle ?? 'FIRST_CYCLE',
      disputedAmount: formatDecimal(input.disputedMinor, input.currency),
      currency: input.currency,
    },
  }
}

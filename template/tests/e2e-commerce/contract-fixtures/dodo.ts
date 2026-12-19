export interface MockDodoPaymentSnapshot {
  businessId: string
  paymentRef: string
  orderId: string
  proof: string
  productRef: string
  amount: number
  currency: string
  customerId: string
  customerEmail: string
  status?: 'succeeded' | 'failed'
}

export function buildDodoPaymentResponse(input: MockDodoPaymentSnapshot) {
  return {
    payment_id: input.paymentRef,
    business_id: input.businessId,
    status: input.status ?? 'succeeded',
    currency: input.currency,
    subtotal: input.amount,
    total_amount: input.amount,
    tax: 0,
    discounts: [],
    metadata: {
      starter_order: input.orderId,
      starter_proof: input.proof,
    },
    product_cart: [{ product_id: input.productRef, quantity: 1 }],
    customer: {
      customer_id: input.customerId,
      email: input.customerEmail,
    },
    invoice_url: `https://checkout.dodopayments.com/invoices/${input.paymentRef}`,
  }
}

export function buildDodoRefundResponse(input: {
  businessId: string
  refundRef: string
  paymentRef: string
  amount: number
  currency: string
  full: boolean
}) {
  return {
    refund_id: input.refundRef,
    business_id: input.businessId,
    payment_id: input.paymentRef,
    status: 'succeeded',
    currency: input.currency,
    amount: input.amount,
    is_partial: !input.full,
  }
}

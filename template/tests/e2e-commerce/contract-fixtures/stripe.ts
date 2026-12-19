export interface MockStripeOrderSnapshot {
  orderId: string
  proof: string
  checkoutRef: string
  productRef: string
  amount: number
  currency: string
  paymentRef: string
  customerRef: string
  subscriptionRef?: string
}

export function buildStripeSessionResponse(order: MockStripeOrderSnapshot, status: 'paid' | 'expired' = 'paid') {
  return {
    id: order.checkoutRef,
    object: 'checkout.session',
    livemode: false,
    mode: 'payment',
    status: status === 'paid' ? 'complete' : 'expired',
    payment_status: status === 'paid' ? 'paid' : 'unpaid',
    currency: order.currency.toLowerCase(),
    amount_total: order.amount,
    customer: order.customerRef,
    metadata: {
      starter_order: order.orderId,
      starter_proof: order.proof,
    },
    total_details: {
      amount_discount: 0,
      amount_tax: 0,
      breakdown: { discounts: [] },
    },
    payment_intent: status === 'paid'
      ? {
          id: order.paymentRef,
          status: 'succeeded',
          amount_received: order.amount,
          latest_charge: {
            id: `ch_${order.paymentRef}`,
            receipt_url: `https://pay.stripe.com/receipts/${order.paymentRef}`,
          },
        }
      : { id: order.paymentRef, status: 'canceled', amount_received: 0 },
    line_items: {
      data: [
        {
          quantity: 1,
          amount_subtotal: order.amount,
          price: { id: order.productRef },
        },
      ],
    },
  }
}

export function buildStripeRefundResponse(input: {
  refundRef: string
  paymentRef: string
  amount: number
  originalAmount: number
  currency: string
  full: boolean
}) {
  return {
    id: input.refundRef,
    status: 'succeeded',
    currency: input.currency.toLowerCase(),
    amount: input.amount,
    payment_intent: input.paymentRef,
    charge: {
      id: `ch_${input.paymentRef}`,
      livemode: false,
      currency: input.currency.toLowerCase(),
      refunded: input.full,
      amount_captured: input.originalAmount,
      payment_intent: input.paymentRef,
    },
  }
}

export function buildStripeInvoiceResponse(input: {
  invoiceRef: string
  subscriptionRef: string
  paymentRef: string
  orderId: string
  proof: string
  productRef: string
  amount: number
  currency: string
  customerRef: string
  starts: number
  expires: number
}) {
  return {
    id: input.invoiceRef,
    object: 'invoice',
    livemode: false,
    status: 'paid',
    paid_out_of_band: false,
    currency: input.currency.toLowerCase(),
    amount_paid: input.amount,
    customer: input.customerRef,
    hosted_invoice_url: `https://invoice.stripe.com/i/${input.invoiceRef}`,
    total_discount_amounts: [],
    total_taxes: [],
    discounts: [],
    subscription: {
      id: input.subscriptionRef,
      metadata: {
        starter_order: input.orderId,
        starter_proof: input.proof,
      },
    },
    subscription_details: {
      metadata: {
        starter_order: input.orderId,
        starter_proof: input.proof,
      },
    },
    payment_intent: {
      id: input.paymentRef,
      status: 'succeeded',
      amount_received: input.amount,
    },
    lines: {
      has_more: false,
      data: [
        {
          type: 'subscription',
          proration: false,
          quantity: 1,
          amount: input.amount,
          subscription: input.subscriptionRef,
          price: { id: input.productRef },
          period: { start: input.starts, end: input.expires },
        },
      ],
    },
  }
}

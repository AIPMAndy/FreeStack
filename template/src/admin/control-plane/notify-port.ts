export interface ChargeSettledNotice {
  readonly orderId: string
  readonly accountId: string
  readonly provider: string
  readonly sku: string
  readonly amountMinor: number
  readonly currency: string
  readonly origin?: string
}

export interface ChargeRefundedNotice {
  readonly orderId: string
  readonly provider: string
  readonly refundRef: string
  readonly amountMinor: number | null
  readonly currency: string
  readonly actor?: string
  readonly origin?: string
}

export interface BillingReviewNotice {
  readonly kind: 'refund' | 'exception'
  readonly provider: string
  readonly ref: string
  readonly orderId?: string | null
  readonly reason: string
  readonly origin?: string
}

export interface TicketCreatedNotice {
  readonly ticketId: string
  readonly subject: string
  readonly category: string
  readonly priority: string
  readonly origin?: string
}

export interface ApprovalPendingNotice {
  readonly approvalId: string
  readonly agentName: string
  readonly operationId: string
  readonly targetId?: string | null
  readonly reason: string
  readonly risk: 'medium' | 'high'
  readonly reviewUrl: string
  readonly expiresAt: number
}

export interface WaitlistMilestoneNotice {
  readonly totalCount: number
  readonly source: string
  readonly origin?: string
}

export type OpsNotifyChannel = 'telegram' | 'feishu' | 'wecom' | 'discord' | 'webhook'

export interface OpsNotifyTestResult {
  readonly ok: boolean
  readonly channel: OpsNotifyChannel
  readonly status?: number
  readonly latencyMs: number
  readonly summary: string
}

/**
 * DIP port for asynchronous operational notifications (Telegram / Feishu / WeCom / Discord / Webhook).
 * Shared across billing, support tickets, waitlist leads, approval queues, and payment lifecycle hooks.
 */
export interface OpsNotifyDispatcher {
  notifyChargeSettled(payload: ChargeSettledNotice): Promise<void>
  notifyChargeRefunded(payload: ChargeRefundedNotice): Promise<void>
  notifyBillingReview(payload: BillingReviewNotice): Promise<void>
  notifyTicketCreated(payload: TicketCreatedNotice): Promise<void>
  notifyApprovalPending(payload: ApprovalPendingNotice): Promise<void>
  notifyWaitlistMilestone(payload: WaitlistMilestoneNotice): Promise<void>
  sendTest(
    channel: OpsNotifyChannel,
    overrides?: Record<string, string | null | undefined>,
    customMessage?: string,
  ): Promise<OpsNotifyTestResult>
}

export const noopOpsNotifyDispatcher: OpsNotifyDispatcher = {
  async notifyChargeSettled() {},
  async notifyChargeRefunded() {},
  async notifyBillingReview() {},
  async notifyTicketCreated() {},
  async notifyApprovalPending() {},
  async notifyWaitlistMilestone() {},
  async sendTest(channel) {
    return {
      ok: false,
      channel,
      latencyMs: 0,
      summary: 'Operational notifications are not configured.',
    }
  },
}

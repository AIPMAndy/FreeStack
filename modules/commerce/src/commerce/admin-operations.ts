import {
  AdminOperationError,
  defineAdminOperation,
  type AdminDatabase,
  type ErasedAdminOperationSpec,
} from '../admin/control-plane/contracts.ts'
import {
  bool,
  enumOf,
  int,
  nullable,
  optional,
  str,
  strictObject,
} from '../admin/control-plane/schema.ts'
import { userEventsTimelineProvider } from '../admin/events.ts'
import { registerSettingsCatalogValidator } from '../admin/settings-test.ts'
import { ensureCommerceRuntimeHooks } from './lifecycle-hooks.ts'
import { queryMergedTimeline } from '../admin/timeline.ts'
import type { AdminTimelineProvider } from '../kernel/contracts.ts'
import { collectAdminTimelineProviders } from '../kernel/module-registry.ts'
import {
  adminAdjustAccountCredits,
  adminBanOrUnbanUser,
  adminSetUserPassword,
  commerceBillingTimelineProvider,
  commerceIdentityTimelineProvider,
  getAdminFunnel,
  getAdminOrderDetail,
  getAdminOverview,
  getAdminUserDetail,
  getOpsHealthSummary,
  listAdminAuditLogs,
  listAdminCreditLedger,
  listAdminOrders,
  listAdminReviews,
  listAdminSubscriptions,
  listAdminUsers,
  listUserSources,
  resolveAdminReview,
} from './admin-service.ts'
import type { IdentityEnv } from './accounts.ts'
import { catalog, type BillingEnv, type Mode } from './billing.ts'
import { grantPlanToAccount } from './direct-grant.ts'
import { adapters } from './providers/index.ts'
import {
  createRedeemBatch,
  exportRedeemCodesCsv,
  listAdminRedeemRecords,
  listRedeemBatches,
  listRedeemCodes,
  redeemTimelineProvider,
  revokeRedeemRecord,
  toggleRedeemCodeStatus,
  type RedeemEnv,
} from './redeem.ts'
import { executeProactiveRefund } from './refund-claim.ts'
import { addAdminDisputeNote, getAdminDispute, listAdminDisputes } from './billing/dispute.ts'
import { previewEmailNormalization } from './email-normalize.ts'
import {
  getAdminSupportTicket,
  listAdminSupportTickets,
  replyAdminSupportTicket,
  supportTimelineProvider,
  updateAdminSupportTicketStatus,
} from './support.ts'

registerSettingsCatalogValidator(catalogJson => {
  catalog({ COMMERCE_CATALOG: catalogJson } as BillingEnv)
})
ensureCommerceRuntimeHooks()

function requireCommerceDb(db: AdminDatabase | null, environment: Mode | null): { db: AdminDatabase; environment: Mode } {
  if (!db || !environment) {
    throw new AdminOperationError('commerce_unavailable', 'Commerce database or environment is not configured', 503)
  }
  return { db, environment }
}

const extraTimelineProviders = new Set<AdminTimelineProvider>()

export function registerTimelineProvider(provider: AdminTimelineProvider): () => void {
  extraTimelineProviders.add(provider)
  return () => {
    extraTimelineProviders.delete(provider)
  }
}

export function getCommerceTimelineProviders(): readonly AdminTimelineProvider[] {
  const byId = new Map<string, AdminTimelineProvider>()
  for (const provider of [
    commerceIdentityTimelineProvider,
    commerceBillingTimelineProvider,
    userEventsTimelineProvider,
    supportTimelineProvider,
    redeemTimelineProvider,
    ...collectAdminTimelineProviders(),
    ...extraTimelineProviders,
  ]) {
    byId.set(provider.id, provider)
  }
  return [...byId.values()]
}

const emptySchema = strictObject({})
const opsHealthSchema = strictObject({
  from: optional(str({ pattern: /^\d{4}-\d{2}-\d{2}$/, min: 10, max: 10 })),
  to: optional(str({ pattern: /^\d{4}-\d{2}-\d{2}$/, min: 10, max: 10 })),
})
const idSchema = strictObject({ id: str({ min: 1, max: 128 }) })
const overviewSchema = strictObject({ days: optional(int({ min: 7, max: 30 })) })
const funnelSchema = strictObject({
  days: optional(int({ min: 7, max: 30 })),
  utm_source: optional(str({ max: 120 })),
  utm_medium: optional(str({ max: 120 })),
  utm_campaign: optional(str({ max: 160 })),
  utm_term: optional(str({ max: 160 })),
  utm_content: optional(str({ max: 160 })),
  country: optional(str({ max: 8 })),
  locale: optional(str({ max: 16 })),
  groupBy: optional(enumOf(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'country', 'locale'] as const)),
})
const usersListSchema = strictObject({
  search: optional(str({ max: 254 })),
  status: optional(enumOf(['all', 'active', 'banned', 'deleted'] as const)),
  role: optional(str({ max: 64 })),
  utmSource: optional(str({ max: 120 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const timelineSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  cursor: optional(str({ max: 256 })),
  direction: optional(enumOf(['desc', 'asc'] as const)),
  limit: optional(int({ min: 1, max: 100 })),
  kinds: optional(str({ max: 256 })),
})
const banSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  reason: str({ min: 2, max: 200 }),
  expiresAt: optional(nullable(int({ min: 1 }))),
})
const unbanSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  reason: str({ min: 2, max: 200 }),
})
const passwordSetSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  newPassword: str({ min: 10, max: 128 }),
  reason: str({ min: 2, max: 200 }),
})
const creditsAdjustSchema = strictObject({
  accountId: str({ min: 1, max: 128 }),
  delta: int({ min: -1_000_000, max: 1_000_000 }),
  reason: str({ min: 2, max: 200 }),
  requestId: optional(str({ min: 12, max: 128, pattern: /^[A-Za-z0-9_-]{12,128}$/ })),
  previewOnly: optional(bool()),
})
const planGrantSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  accountId: optional(str({ min: 1, max: 128 })),
  sku: str({ min: 1, max: 160 }),
  periods: int({ min: 1, max: 120 }),
  reason: str({ min: 2, max: 200 }),
  requestId: optional(str({ min: 12, max: 128, pattern: /^[A-Za-z0-9_-]{12,128}$/ })),
})
const ordersListSchema = strictObject({
  search: optional(str({ max: 120 })),
  provider: optional(str({ max: 32 })),
  status: optional(str({ max: 32 })),
  kind: optional(enumOf(['pack', 'feature', 'subscription'] as const)),
  includeInternal: optional(bool()),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const orderRefundSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  chargeId: optional(str({ min: 1, max: 128 })),
  reason: str({ min: 2, max: 200 }),
  cancelSubscription: optional(bool()),
})
const subsListSchema = strictObject({
  search: optional(str({ max: 120 })),
  status: optional(str({ max: 32 })),
  provider: optional(str({ max: 32 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const creditsLedgerSchema = strictObject({
  accountId: optional(str({ max: 128 })),
  action: optional(str({ max: 32 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const reviewsListSchema = strictObject({
  status: optional(enumOf(['unresolved', 'resolved', 'all'] as const)),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const reviewsResolveSchema = strictObject({
  kind: enumOf(['refund', 'exception'] as const),
  provider: str({ min: 1, max: 32 }),
  ref: str({ min: 1, max: 160 }),
  note: str({ min: 2, max: 200 }),
  creditAction: optional(enumOf(['none', 'reclaim_unspent'] as const)),
  selectedStarts: optional(int({ min: 1 })),
  selectedExpires: optional(int({ min: 1 })),
  expectedConflictEventRef: optional(str({ min: 1, max: 160 })),
})
const auditListSchema = strictObject({
  search: optional(str({ max: 120 })),
  action: optional(str({ max: 64 })),
  targetType: optional(str({ max: 48 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const ticketsListSchema = strictObject({
  status: optional(enumOf(['open', 'pending', 'resolved', 'closed'] as const)),
  priority: optional(enumOf(['low', 'normal', 'high', 'urgent'] as const)),
  category: optional(enumOf(['billing', 'technical', 'account', 'other'] as const)),
  userId: optional(str({ max: 128 })),
  search: optional(str({ max: 120 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const ticketReplySchema = strictObject({
  id: str({ min: 1, max: 128 }),
  body: str({ min: 2, max: 4000 }),
  status: optional(enumOf(['open', 'pending', 'resolved', 'closed'] as const)),
  sendEmail: optional(bool()),
})
const ticketStatusSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  status: enumOf(['open', 'pending', 'resolved', 'closed'] as const),
  priority: optional(enumOf(['low', 'normal', 'high', 'urgent'] as const)),
})
const redeemBatchesListSchema = strictObject({
  search: optional(str({ max: 120 })),
  kind: optional(enumOf(['credits', 'subscription'] as const)),
  status: optional(enumOf(['active', 'disabled'] as const)),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const redeemBatchCreateSchema = strictObject({
  name: str({ min: 1, max: 120 }),
  description: optional(str({ max: 500 })),
  kind: enumOf(['credits', 'subscription'] as const),
  credits: optional(int({ min: 1, max: 10_000_000 })),
  creditExpireDays: optional(nullable(int({ min: 1, max: 3650 }))),
  planSku: optional(nullable(str({ min: 1, max: 160 }))),
  durationDays: optional(nullable(int({ min: 1, max: 1825 }))),
  totalCodes: int({ min: 1, max: 1000 }),
  prefix: optional(str({ max: 8 })),
  codeExpiresAt: optional(nullable(int({ min: 1 }))),
})
const redeemCodesListSchema = strictObject({
  batchNo: optional(str({ max: 64 })),
  status: optional(enumOf(['available', 'redeemed', 'disabled', 'revoked'] as const)),
  search: optional(str({ max: 64 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const redeemCodesExportSchema = strictObject({
  batchNo: optional(str({ max: 64 })),
  status: optional(enumOf(['available', 'redeemed', 'disabled', 'revoked'] as const)),
})
const redeemCodeToggleSchema = strictObject({
  code: str({ min: 4, max: 64 }),
  enabled: bool(),
  reason: optional(str({ max: 200 })),
})
const redeemRecordsListSchema = strictObject({
  batchNo: optional(str({ max: 64 })),
  accountId: optional(str({ max: 128 })),
  status: optional(enumOf(['applied', 'revoked'] as const)),
  search: optional(str({ max: 120 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const redeemRecordRevokeSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  reason: str({ min: 2, max: 200 }),
})
const reviewsDisputeListSchema = strictObject({
  status: optional(enumOf(['open', 'won', 'lost', 'all'] as const)),
  provider: optional(str({ max: 32 })),
  search: optional(str({ max: 120 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const reviewsDisputeGetSchema = strictObject({
  disputeRef: optional(str({ min: 1, max: 160 })),
  paymentRef: optional(str({ max: 160 })),
  provider: optional(str({ max: 32 })),
})
const reviewsDisputeNoteSchema = strictObject({
  disputeRef: optional(str({ min: 1, max: 160 })),
  paymentRef: optional(str({ max: 160 })),
  ref: optional(str({ min: 1, max: 160 })),
  provider: optional(str({ max: 32 })),
  note: optional(str({ min: 1, max: 2000 })),
  adminNote: optional(str({ min: 1, max: 2000 })),
})
const emailNormalizePreviewSchema = strictObject({
  email: str({ min: 1, max: 254 }),
  blockedDomains: optional(str({ max: 4000 })),
})

export const commerceAdminOperations: readonly ErasedAdminOperationSpec[] = [
  // ── Overview, Funnel & Ops Health ────────────────────────────────────────
  defineAdminOperation({
    id: 'analytics.overview.get',
    group: 'analytics',
    mode: 'read',
    risk: 'low',
    capability: 'admin.analytics.read',
    summary: 'Get admin overview dashboard',
    description: 'Read 4 core business KPIs (excluding admin/redeem providers), daily trend series, A7s summary, and next-step alerts.',
    http: { method: 'GET', path: '/api/admin/overview' },
    inputSchema: overviewSchema.jsonSchema,
    parseInput: overviewSchema.parse,
    async execute(input, ctx) {
      const days = input.days === 14 ? 14 : input.days === 30 ? 30 : 7
      return getAdminOverview(ctx.db, ctx.env as BillingEnv & Record<string, unknown>, ctx.environment, days, ctx.fetch ?? fetch, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'analytics.funnel.get',
    group: 'analytics',
    mode: 'read',
    risk: 'low',
    capability: 'admin.analytics.read',
    summary: 'Get 7-dimension full-funnel attribution',
    description: 'Read 5-step A7s-to-Commerce conversion funnel with 7 attribution drilldown filters and full facet dropdowns.',
    http: { method: 'GET', path: '/api/admin/funnel' },
    inputSchema: funnelSchema.jsonSchema,
    parseInput: funnelSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return getAdminFunnel(db, ctx.env as BillingEnv & Record<string, unknown>, environment, input, ctx.fetch ?? fetch, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'analytics.ops_health.get',
    group: 'analytics',
    mode: 'read',
    risk: 'low',
    capability: 'admin.analytics.read',
    summary: 'Get operational health snapshot',
    description:
      'Read privacy-safe operational health aggregates (order conversion/failure, refund/exception review backlog, media job failure rate, and waitlist velocity) for the last 24h or an explicit 1–31 day window.',
    http: { method: 'GET', path: '/api/admin/ops-health' },
    inputSchema: opsHealthSchema.jsonSchema,
    parseInput: opsHealthSchema.parse,
    async execute(input, ctx) {
      return getOpsHealthSummary(
        ctx.db,
        ctx.mediaDb ?? null,
        ctx.environment,
        ctx.nowEpoch,
        input.from || input.to ? { from: input.from, to: input.to } : undefined,
        ctx.waitlistDb ?? null,
      )
    },
  }),

  // ── Users Directory, 360° Profile, Timeline & 5 Rescue Actions ──────────
  defineAdminOperation({
    id: 'users.list',
    group: 'users',
    mode: 'read',
    risk: 'low',
    capability: 'admin.users.read',
    summary: 'List users with aggregated credit balances',
    description: 'Paginated user directory with single-query aggregated balances, roles, attribution, and status filters.',
    http: { method: 'GET', path: '/api/admin/users' },
    inputSchema: usersListSchema.jsonSchema,
    parseInput: usersListSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listAdminUsers(db, ctx.env as BillingEnv, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'users.sources.list',
    group: 'users',
    mode: 'read',
    risk: 'low',
    capability: 'admin.users.read',
    summary: 'List user attribution sources',
    description: 'Return distinct first-touch utm_source and country buckets for user filtering.',
    http: { method: 'GET', path: '/api/admin/users/sources' },
    inputSchema: emptySchema.jsonSchema,
    parseInput: emptySchema.parse,
    async execute(_input, ctx) {
      const { db } = requireCommerceDb(ctx.db, ctx.environment)
      return listUserSources(db)
    },
  }),

  defineAdminOperation({
    id: 'users.get',
    group: 'users',
    mode: 'read',
    risk: 'low',
    capability: 'admin.users.read',
    summary: 'Get user 360 profile',
    description: 'Inspect user identity, accounts, balances, RBAC roles, first-touch attribution, subscriptions, and recent orders.',
    http: { method: 'GET', path: '/api/admin/users/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return getAdminUserDetail(db, ctx.env as BillingEnv, environment, input.id)
    },
  }),

  defineAdminOperation({
    id: 'users.timeline.list',
    group: 'users',
    mode: 'read',
    risk: 'low',
    capability: 'admin.users.read',
    summary: 'List user multi-source activity timeline',
    description: 'Query merged chronological timeline across orders, credits, tickets, events, media jobs, and admin actions.',
    http: { method: 'GET', path: '/api/admin/users/:id/timeline' },
    inputSchema: timelineSchema.jsonSchema,
    parseInput: timelineSchema.parse,
    async execute(input, ctx) {
      const { db } = requireCommerceDb(ctx.db, ctx.environment)
      const kinds = input.kinds
        ? input.kinds
            .split(',')
            .map(k => k.trim())
            .filter(Boolean)
        : undefined
      let accountIds: string[] = []
      try {
        const { results } = await db
          .prepare('SELECT account_id AS accountId FROM starter_members WHERE user_id = ?')
          .bind(input.id)
          .all<{ accountId: string }>()
        accountIds = results.map(r => r.accountId)
      } catch {
        // Ignore if table unavailable; providers fall back to userId.
      }
      return queryMergedTimeline(
        getCommerceTimelineProviders(),
        {
          userId: input.id,
          accountIds,
          cursor: input.cursor,
          direction: input.direction,
          limit: input.limit,
          kinds,
        },
        ctx.env,
      )
    },
  }),

  defineAdminOperation({
    id: 'users.ban',
    group: 'users',
    mode: 'write',
    risk: 'high',
    capability: 'admin.users.ban',
    summary: 'Ban user account',
    description: 'Suspend a user, revoke all active browser sessions and agent keys, and write an immutable audit entry.',
    http: { method: 'POST', path: '/api/admin/users/:id/ban' },
    inputSchema: banSchema.jsonSchema,
    parseInput: banSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      const { db } = requireCommerceDb(ctx.db, ctx.environment)
      return adminBanOrUnbanUser(
        db,
        ctx.principal,
        {
          userId: input.id,
          action: 'ban',
          reason: input.reason,
          expiresAt: input.expiresAt,
        },
        ctx.env as IdentityEnv & Record<string, unknown>,
      )
    },
  }),

  defineAdminOperation({
    id: 'users.unban',
    group: 'users',
    mode: 'write',
    risk: 'high',
    capability: 'admin.users.ban',
    summary: 'Unban user account',
    description: 'Lift a user suspension and write an immutable audit log.',
    http: { method: 'POST', path: '/api/admin/users/:id/unban' },
    inputSchema: unbanSchema.jsonSchema,
    parseInput: unbanSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      const { db } = requireCommerceDb(ctx.db, ctx.environment)
      return adminBanOrUnbanUser(
        db,
        ctx.principal,
        {
          userId: input.id,
          action: 'unban',
          reason: input.reason,
        },
        ctx.env as IdentityEnv & Record<string, unknown>,
      )
    },
  }),

  defineAdminOperation({
    id: 'users.password.set',
    group: 'users',
    mode: 'write',
    risk: 'human_only',
    capability: 'admin.passwords.reset',
    summary: 'Set user password (human only)',
    description: 'Reset a user password with PBKDF2-100k and revoke all active sessions (human administrators only).',
    http: { method: 'POST', path: '/api/admin/users/:id/password' },
    inputSchema: passwordSetSchema.jsonSchema,
    parseInput: passwordSetSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      const { db } = requireCommerceDb(ctx.db, ctx.environment)
      return adminSetUserPassword(
        db,
        ctx.principal,
        {
          userId: input.id,
          newPassword: input.newPassword,
          reason: input.reason,
        },
        ctx.env as IdentityEnv & Record<string, unknown>,
      )
    },
  }),

  defineAdminOperation({
    id: 'users.credits.adjust',
    group: 'credits',
    mode: 'write',
    risk: 'high',
    capability: 'admin.credits.adjust',
    summary: 'Adjust account credits',
    description: 'Grant or deduct credits atomically with before/after balance snapshot and idempotency key.',
    http: { method: 'POST', path: '/api/admin/credits/adjust' },
    inputSchema: creditsAdjustSchema.jsonSchema,
    parseInput: creditsAdjustSchema.parse,
    extractTargetId: input => input.accountId,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return adminAdjustAccountCredits(db, environment, ctx.principal, input)
    },
  }),

  defineAdminOperation({
    id: 'users.plan.grant',
    group: 'subscriptions',
    mode: 'write',
    risk: 'high',
    capability: 'admin.plans.grant',
    summary: 'Direct-grant plan or credit pack',
    description: 'Grant a catalog subscription, pack, or feature directly to an account with seamless same-SKU extension.',
    http: { method: 'POST', path: '/api/admin/users/:id/grant-plan' },
    inputSchema: planGrantSchema.jsonSchema,
    parseInput: planGrantSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      let targetAccountId = input.accountId
      if (!targetAccountId) {
        const personal = await db
          .prepare('SELECT id FROM starter_accounts WHERE personal_user = ?')
          .bind(input.id)
          .first<{ id: string }>()
        if (!personal) {
          throw new AdminOperationError('account_not_found', 'Personal account not found for user', 404)
        }
        targetAccountId = personal.id
      } else {
        // Prevent IDOR: verify the supplied accountId actually belongs to the target user `:id`.
        const membership = await db
          .prepare(
            `SELECT 1 AS ok
               FROM starter_accounts a
               LEFT JOIN starter_members m ON m.account_id = a.id AND m.user_id = ?
              WHERE a.id = ? AND (a.personal_user = ? OR m.user_id IS NOT NULL)
              LIMIT 1`,
          )
          .bind(input.id, targetAccountId, input.id)
          .first<{ ok: number }>()
        if (!membership) {
          throw new AdminOperationError(
            'account_user_mismatch',
            'Target accountId does not belong to the specified user',
            403,
          )
        }
      }
      return grantPlanToAccount(
        db,
        ctx.env as BillingEnv,
        environment,
        ctx.principal,
        {
          accountId: targetAccountId,
          sku: input.sku,
          periods: input.periods,
          reason: input.reason,
          requestId: input.requestId,
        },
        ctx.nowEpoch,
      )
    },
  }),

  // ── Orders, Refunds, Subscriptions, Credit Ledger, Reviews, Audit ────────
  defineAdminOperation({
    id: 'orders.list',
    group: 'orders',
    mode: 'read',
    risk: 'low',
    capability: 'admin.orders.read',
    summary: 'List orders',
    description: 'Search and paginate customer orders across Waffo, Dodo, Stripe, and optional internal records.',
    http: { method: 'GET', path: '/api/admin/orders' },
    inputSchema: ordersListSchema.jsonSchema,
    parseInput: ordersListSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listAdminOrders(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'orders.get',
    group: 'orders',
    mode: 'read',
    risk: 'low',
    capability: 'admin.orders.read',
    summary: 'Get order detail',
    description: 'Inspect an order together with its charges, credit spend status, refunds, and proactive refund claims.',
    http: { method: 'GET', path: '/api/admin/orders/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return getAdminOrderDetail(db, environment, input.id)
    },
  }),

  defineAdminOperation({
    id: 'orders.refund',
    group: 'orders',
    mode: 'write',
    risk: 'high',
    openWorld: true,
    capability: 'admin.orders.refund',
    summary: 'Refund order via upstream payment gateway',
    description: 'Initiate an idempotent full refund on Waffo, Dodo, or Stripe and reclaim unspent credits from that exact batch.',
    http: { method: 'POST', path: '/api/admin/orders/:id/refund' },
    inputSchema: orderRefundSchema.jsonSchema,
    parseInput: orderRefundSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      const channels = adapters(ctx.env as BillingEnv)
      return executeProactiveRefund(
        db,
        ctx.env as BillingEnv,
        environment,
        channels,
        ctx.principal,
        {
          orderId: input.id,
          chargeId: input.chargeId,
          reason: input.reason,
          cancelSubscription: input.cancelSubscription,
        },
        ctx.nowEpoch,
        ctx.waitUntil,
      )
    },
  }),

  defineAdminOperation({
    id: 'subscriptions.list',
    group: 'subscriptions',
    mode: 'read',
    risk: 'low',
    capability: 'admin.subscriptions.read',
    summary: 'List subscriptions',
    description: 'List active, canceling, past-due, paused, and ended subscriptions with current service windows.',
    http: { method: 'GET', path: '/api/admin/subscriptions' },
    inputSchema: subsListSchema.jsonSchema,
    parseInput: subsListSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listAdminSubscriptions(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'credits.ledger.list',
    group: 'credits',
    mode: 'read',
    risk: 'low',
    capability: 'admin.credits.read',
    summary: 'List credit ledger entries',
    description: 'Inspect batch credit grants, holds, spends, releases, reclaims, and admin credit adjustments.',
    http: { method: 'GET', path: '/api/admin/credits/ledger' },
    inputSchema: creditsLedgerSchema.jsonSchema,
    parseInput: creditsLedgerSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listAdminCreditLedger(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'reviews.list',
    group: 'reviews',
    mode: 'read',
    risk: 'low',
    capability: 'admin.reviews.read',
    summary: 'List billing reviews and period conflicts',
    description: 'List unresolved or historical refund reviews and CAS subscription period conflict candidates.',
    http: { method: 'GET', path: '/api/admin/reviews' },
    inputSchema: reviewsListSchema.jsonSchema,
    parseInput: reviewsListSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listAdminReviews(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'reviews.resolve',
    group: 'reviews',
    mode: 'write',
    risk: 'high',
    capability: 'admin.reviews.resolve',
    summary: 'Resolve billing review or period conflict',
    description: 'Record an audited resolution for a refund review, billing exception, or same-millisecond period conflict.',
    http: { method: 'POST', path: '/api/admin/reviews/resolve' },
    inputSchema: reviewsResolveSchema.jsonSchema,
    parseInput: reviewsResolveSchema.parse,
    extractTargetId: input => `${input.provider}:${input.ref}`,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return resolveAdminReview(db, environment, ctx.principal, input)
    },
  }),

  defineAdminOperation({
    id: 'reviews.dispute.list',
    group: 'reviews',
    mode: 'read',
    risk: 'low',
    capability: 'admin.reviews.read',
    summary: 'List payment chargeback disputes',
    description: 'List tri-state payment disputes with freeze state, reclaimed and shortfall credits, and evidence deadlines.',
    http: { method: 'GET', path: '/api/admin/reviews/disputes' },
    inputSchema: reviewsDisputeListSchema.jsonSchema,
    parseInput: reviewsDisputeListSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listAdminDisputes(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'reviews.dispute.get',
    group: 'reviews',
    mode: 'read',
    risk: 'low',
    capability: 'admin.reviews.read',
    summary: 'Get payment chargeback dispute detail',
    description: 'Read one payment dispute with frozen batch, shortfall, reclaim latch, and internal case note.',
    http: { method: 'GET', path: '/api/admin/reviews/disputes/:disputeRef' },
    inputSchema: reviewsDisputeGetSchema.jsonSchema,
    parseInput: reviewsDisputeGetSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return getAdminDispute(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'reviews.dispute.note',
    group: 'reviews',
    mode: 'write',
    risk: 'medium',
    capability: 'admin.reviews.resolve',
    summary: 'Add internal note to a dispute case',
    description: 'Add an internal admin case note to a payment dispute without ever mutating upstream tri-state status.',
    http: { method: 'POST', path: '/api/admin/reviews/disputes/note' },
    inputSchema: reviewsDisputeNoteSchema.jsonSchema,
    parseInput: reviewsDisputeNoteSchema.parse,
    extractTargetId: input => input.disputeRef ?? input.paymentRef ?? input.ref ?? 'unknown',
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return addAdminDisputeNote(db, environment, ctx.principal, input, ctx.nowEpoch)
    },
  }),

  defineAdminOperation({
    id: 'audit.list',
    group: 'audit',
    mode: 'read',
    risk: 'low',
    capability: 'admin.audit.read',
    summary: 'List immutable admin audit logs',
    description: 'Read append-only administrative audit records filtered by action, target type, or search term.',
    http: { method: 'GET', path: '/api/admin/audit' },
    inputSchema: auditListSchema.jsonSchema,
    parseInput: auditListSchema.parse,
    async execute(input, ctx) {
      const { db } = requireCommerceDb(ctx.db, ctx.environment)
      return listAdminAuditLogs(db, input)
    },
  }),

  // ── In-App Support Tickets ───────────────────────────────────────────────
  defineAdminOperation({
    id: 'tickets.list',
    group: 'tickets',
    mode: 'read',
    risk: 'low',
    capability: 'admin.tickets.read',
    summary: 'List support tickets',
    description: 'Filter and paginate in-app support tickets by status, priority, category, or user.',
    http: { method: 'GET', path: '/api/admin/tickets' },
    inputSchema: ticketsListSchema.jsonSchema,
    parseInput: ticketsListSchema.parse,
    async execute(input, ctx) {
      if (!ctx.db) {
        return { items: [], total: 0, page: input.page ?? 1, pageSize: input.pageSize ?? 20 }
      }
      return listAdminSupportTickets(ctx.db, input)
    },
  }),

  defineAdminOperation({
    id: 'tickets.get',
    group: 'tickets',
    mode: 'read',
    risk: 'low',
    capability: 'admin.tickets.read',
    summary: 'Get support ticket thread',
    description: 'Read a support ticket and its full ordered message conversation.',
    http: { method: 'GET', path: '/api/admin/tickets/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    async execute(input, ctx) {
      if (!ctx.db) throw new AdminOperationError('database_unavailable', 'Database unavailable', 503)
      return getAdminSupportTicket(ctx.db, input.id)
    },
  }),

  defineAdminOperation({
    id: 'tickets.reply',
    group: 'tickets',
    mode: 'write',
    risk: 'medium',
    openWorld: true,
    capability: 'admin.tickets.reply',
    summary: 'Reply to support ticket',
    description: 'Post an admin reply using D1 db.batch() and optionally notify the user via the 8-language MailProvider.',
    http: { method: 'POST', path: '/api/admin/tickets/:id/reply' },
    inputSchema: ticketReplySchema.jsonSchema,
    parseInput: ticketReplySchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      if (!ctx.db) throw new AdminOperationError('database_unavailable', 'Database unavailable', 503)
      return replyAdminSupportTicket(ctx.db, ctx.env as BillingEnv & Record<string, unknown>, ctx.principal, {
        ticketId: input.id,
        body: input.body,
        status: input.status,
        sendEmail: input.sendEmail,
      })
    },
  }),

  defineAdminOperation({
    id: 'tickets.status.update',
    group: 'tickets',
    mode: 'write',
    risk: 'medium',
    capability: 'admin.tickets.write',
    summary: 'Update support ticket status',
    description: 'Transition a support ticket status or priority with an immutable audit entry.',
    http: { method: 'PATCH', path: '/api/admin/tickets/:id' },
    inputSchema: ticketStatusSchema.jsonSchema,
    parseInput: ticketStatusSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      if (!ctx.db) throw new AdminOperationError('database_unavailable', 'Database unavailable', 503)
      return updateAdminSupportTicketStatus(ctx.db, ctx.principal, input.id, input.status, input.priority)
    },
  }),

  // ── Redeem Codes (Gated by COMMERCE_REDEEM_ENABLED on public user flows) ─
  defineAdminOperation({
    id: 'redeem.batches.list',
    group: 'redeem',
    mode: 'read',
    risk: 'low',
    capability: 'admin.redeem.read',
    summary: 'List redeem code batches',
    description: 'List credit and subscription redeem batches with per-status code counts.',
    http: { method: 'GET', path: '/api/admin/redeem/batches' },
    inputSchema: redeemBatchesListSchema.jsonSchema,
    parseInput: redeemBatchesListSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listRedeemBatches(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'redeem.batches.create',
    group: 'redeem',
    mode: 'write',
    risk: 'medium',
    capability: 'admin.redeem.write',
    summary: 'Create redeem code batch',
    description: 'Generate a batch of unique unambiguous credit or subscription redeem codes using D1 parameter chunking.',
    http: { method: 'POST', path: '/api/admin/redeem/batches' },
    inputSchema: redeemBatchCreateSchema.jsonSchema,
    parseInput: redeemBatchCreateSchema.parse,
    extractTargetId: input => input.name,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return createRedeemBatch(db, ctx.env as RedeemEnv, environment, ctx.principal, {
        name: input.name,
        description: input.description,
        kind: input.kind,
        credits: input.credits,
        creditExpireDays: input.creditExpireDays ?? null,
        planSku: input.planSku ?? null,
        durationDays: input.durationDays ?? null,
        totalCodes: input.totalCodes,
        prefix: input.prefix,
        codeExpiresAt: input.codeExpiresAt ?? null,
      })
    },
  }),

  defineAdminOperation({
    id: 'redeem.codes.list',
    group: 'redeem',
    mode: 'read',
    risk: 'low',
    capability: 'admin.redeem.read',
    summary: 'List redeem codes',
    description: 'Filter and paginate generated redeem codes by batch number, status, or code search.',
    http: { method: 'GET', path: '/api/admin/redeem/codes' },
    inputSchema: redeemCodesListSchema.jsonSchema,
    parseInput: redeemCodesListSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listRedeemCodes(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'redeem.codes.export_csv',
    group: 'redeem',
    mode: 'write',
    risk: 'high',
    capability: 'admin.redeem.export',
    summary: 'Export redeem codes CSV',
    description: 'Export formula-injection-safe CSV containing redeem codes and direct /account/redeem?code= links with an immutable audit entry.',
    http: { method: 'POST', path: '/api/admin/redeem/codes/export' },
    inputSchema: redeemCodesExportSchema.jsonSchema,
    parseInput: redeemCodesExportSchema.parse,
    extractTargetId: input => input.batchNo ?? 'all',
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return exportRedeemCodesCsv(db, ctx.env as RedeemEnv, environment, input, ctx.principal)
    },
  }),

  defineAdminOperation({
    id: 'redeem.codes.toggle',
    group: 'redeem',
    mode: 'write',
    risk: 'medium',
    capability: 'admin.redeem.write',
    summary: 'Enable or disable redeem code',
    description: 'Toggle an unredeemed code between available and disabled states with an audit log entry.',
    http: { method: 'POST', path: '/api/admin/redeem/codes/:code/toggle' },
    inputSchema: redeemCodeToggleSchema.jsonSchema,
    parseInput: redeemCodeToggleSchema.parse,
    extractTargetId: input => input.code,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return toggleRedeemCodeStatus(db, environment, ctx.principal, input)
    },
  }),

  defineAdminOperation({
    id: 'redeem.records.list',
    group: 'redeem',
    mode: 'read',
    risk: 'low',
    capability: 'admin.redeem.read',
    summary: 'List redemption records',
    description: 'List applied and revoked code redemptions across personal and team accounts.',
    http: { method: 'GET', path: '/api/admin/redeem/records' },
    inputSchema: redeemRecordsListSchema.jsonSchema,
    parseInput: redeemRecordsListSchema.parse,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return listAdminRedeemRecords(db, environment, input)
    },
  }),

  defineAdminOperation({
    id: 'settings.email_normalize_preview',
    group: 'settings',
    mode: 'read',
    risk: 'low',
    capability: 'admin.settings.read',
    summary: 'Preview email alias normalization',
    description: 'Preview delivery vs canonical email addresses, whitelist folding, and disposable domain bonus blocking without sending mail.',
    http: { method: 'POST', path: '/api/admin/settings/email-normalize-preview' },
    inputSchema: emailNormalizePreviewSchema.jsonSchema,
    parseInput: emailNormalizePreviewSchema.parse,
    async execute(input, ctx) {
      let savedDomains = ''
      if (ctx.db) {
        const row = await ctx.db
          .prepare("SELECT value FROM starter_runtime_config WHERE key = 'AUTH_BLOCKED_EMAIL_DOMAINS' AND encrypted = 0")
          .bind()
          .first<{ value: string }>()
          .catch(() => null)
        if (row && typeof row.value === 'string') savedDomains = row.value
      }
      const mergedBlocked = [savedDomains, input.blockedDomains ?? ''].filter(Boolean).join(',')
      const preview = previewEmailNormalization(input.email, mergedBlocked)
      return {
        ...preview,
        preview,
        aliasNormalizationEnabled: ctx.env.EMAIL_ALIAS_NORMALIZATION_ENABLED !== 'false' && ctx.env.EMAIL_ALIAS_NORMALIZATION_ENABLED !== false,
        signupBonusEnabled: ctx.env.SIGNUP_BONUS_ENABLED === 'true',
      }
    },
  }),

  defineAdminOperation({
    id: 'redeem.records.revoke',
    group: 'redeem',
    mode: 'write',
    risk: 'high',
    capability: 'admin.redeem.revoke',
    summary: 'Revoke redemption record',
    description: 'Atomically reclaim unused credits and unused subscription service windows from an applied redemption.',
    http: { method: 'POST', path: '/api/admin/redeem/records/:id/revoke' },
    inputSchema: redeemRecordRevokeSchema.jsonSchema,
    parseInput: redeemRecordRevokeSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      const { db, environment } = requireCommerceDb(ctx.db, ctx.environment)
      return revokeRedeemRecord(db, environment, ctx.principal, {
        recordId: input.id,
        reason: input.reason,
      })
    },
  }),
]

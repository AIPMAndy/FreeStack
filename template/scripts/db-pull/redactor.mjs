import { createHmac, randomBytes } from 'node:crypto'

/**
 * Migration tracking tables copied verbatim so local migration preflight checks stay exact.
 */
export const MIGRATION_LEDGER_TABLES = new Set([
  'd1_migrations',
  'starter_media_migrations',
  'starter_marketing_migrations',
  'starter_owner_migrations',
  'starter_rate_limit_migrations',
])

/**
 * Tier-0 tables kept strictly empty (0 rows fetched from remote D1) to guarantee no live
 * sessions, tokens, passwords, secrets, encrypted runtime config, audit trails, View-As
 * sessions, or user PII ever land on a developer workstation.
 *
 * Verified against 0001..0012 + template + media + marketing schemas: 0 foreign-key violations
 * from any retained table into this set.
 */
export const TIER_0_EMPTY_TABLES = new Set([
  'starter_sessions',
  'starter_session_details',
  'starter_agent_tokens',
  'starter_key_history',
  'starter_admin_agent_keys',
  'starter_password_credentials',
  'starter_password_resets',
  'starter_login_links',
  'starter_email_verifications',
  'starter_oauth_requests',
  'starter_login_rate',
  'starter_rate_limits',
  'starter_runtime_config',
  'starter_team_invites',
  'starter_dodo_portal_authorizations',
  'starter_identities',
  'starter_user_events',
  'starter_user_attributions',
  'starter_support_tickets',
  'starter_support_messages',
  'starter_marketing_waitlist',
  'starter_user_avatars',
  'starter_file_purges',
  'starter_admin_approvals',
  'starter_admin_executions',
  'starter_admin_audit',
  'starter_order_refund_claims',
  'starter_admin_user_roles',
  'starter_admin_view_as_sessions',
  'starter_email_aliases',
])

/**
 * Known non-sensitive tables whose rows are safe to copy verbatim (with optional environment rewrite).
 */
export const SAFE_VERBATIM_TABLES = new Set([
  'starter_accounts',
  'starter_active_service_windows',
  'starter_admin_agents',
  'starter_admin_permissions',
  'starter_admin_role_permissions',
  'starter_admin_roles',
  'starter_billing_reviews',
  'starter_blog_categories',
  'starter_blog_posts',
  'starter_credit_batches',
  'starter_credit_ledger',
  'starter_holds',
  'starter_members',
  'starter_payment_events',
  'starter_redeem_batches',
  'starter_tasks',
])

export const TABLE_ENVIRONMENT_COLUMNS = {
  starter_dispute_freezes: 'dispute_environment',
}

export function environmentColumnForTable(tableName, columns = []) {
  if (Object.hasOwn(TABLE_ENVIRONMENT_COLUMNS, tableName)) {
    const mapped = TABLE_ENVIRONMENT_COLUMNS[tableName]
    if (columns.length === 0 || columns.some((c) => c.name === mapped)) return mapped
  }
  return columns.some((c) => c.name === 'environment') ? 'environment' : null
}

const SENSITIVE_RUNTIME_CONFIG_KEY_RE = /^(?:OPS_NOTIFY_|STRIPE_|DODO_|WAFFO_|CRISP_|TAWK_|BF16_|OPENROUTER_|EVOLINK_|TURNSTILE_|COMMERCE_GOOGLE_|COMMERCE_RESEND_|COMMERCE_SMTP_|COMMERCE_CF_EMAIL_)|(?:_API_KEY|_SECRET|_TOKEN|_WEBHOOK|_RELAY|_PRIVATE_KEY|_PASSWORD|_PASSWD|_CREDENTIAL)$/i

const UNKNOWN_SENSITIVE_COLUMN_RE = /(?:^|_)(?:email|phone|mobile|secret|token|password|passwd|hash|address|ip|cookie|api_?key|private_?key|webhook|receipt_?url|checkout_?url|authorization|credential|ssn|tax_?id|card)(?:$|_)/i

/**
 * Returns true if a `starter_runtime_config` row must always be dropped even when callers
 * supply custom row-level policies.
 */
export function isSensitiveRuntimeConfigRow(row) {
  if (!row || typeof row !== 'object') return true
  if (Number(row.encrypted) === 1) return true
  const key = typeof row.key === 'string' ? row.key.trim() : ''
  if (!key) return true
  return SENSITIVE_RUNTIME_CONFIG_KEY_RE.test(key)
}

export function isTier0Table(tableName) {
  return TIER_0_EMPTY_TABLES.has(tableName)
}

function isKnownTable(tableName) {
  return (
    MIGRATION_LEDGER_TABLES.has(tableName) ||
    TIER_0_EMPTY_TABLES.has(tableName) ||
    SAFE_VERBATIM_TABLES.has(tableName) ||
    tableName === 'starter_environment' ||
    Object.hasOwn(TIER_1_TABLE_RULES, tableName)
  )
}

/**
 * Creates a per-run consistent pseudonymization engine. All mappings live strictly in memory
 * for the duration of one pull so linked tables (`starter_charges`, `starter_refunds`,
 * `starter_payment_disputes`, `starter_pending_renewals`, `starter_early_refunds`,
 * `starter_orders`, `starter_subscription_periods`, `starter_redeem_codes`, `starter_redeem_records`)
 * retain relational integrity while guaranteeing a local admin action can NEVER hit a live gateway.
 */
export function createRedactor({
  localOrigin = 'http://127.0.0.1:5173',
  keepEnvironment = false,
  runSecret = randomBytes(32),
  customRules = {},
} = {}) {
  const caches = {
    payment: new Map(),
    subscription: new Map(),
    dispute: new Map(),
    refund: new Map(),
    checkout: new Map(),
    redeem: new Map(),
    subject: new Map(),
  }

  const warnings = new Set()
  const stats = {
    skippedTables: [],
    redactedRows: 0,
    pseudonymizedRefs: 0,
    environmentRewrites: 0,
    unknownColumnsRedacted: [],
  }

  function hmacTag(namespace, value, length = 20) {
    return createHmac('sha256', runSecret)
      .update(`${namespace}:${String(value)}`)
      .digest('hex')
      .slice(0, length)
  }

  function mapRef(bucket, prefix, rawValue, length = 20) {
    if (rawValue === null || rawValue === undefined) return null
    const str = String(rawValue)
    if (!str) return str
    if (str.startsWith(prefix)) return str
    const map = caches[bucket]
    const existing = map.get(str)
    if (existing) return existing
    const next = `${prefix}${hmacTag(bucket, str, length)}`
    map.set(str, next)
    stats.pseudonymizedRefs += 1
    return next
  }

  function mapRedeemCode(rawCode) {
    if (rawCode === null || rawCode === undefined) return rawCode
    const str = String(rawCode)
    if (!str || str.startsWith('LOCAL-')) return str
    const existing = caches.redeem.get(str)
    if (existing) return existing
    const tag = hmacTag('redeem', str, 12).toUpperCase()
    const next = `LOCAL-${tag.slice(0, 4)}-${tag.slice(4, 8)}-${tag.slice(8, 12)}`
    caches.redeem.set(str, next)
    stats.pseudonymizedRefs += 1
    return next
  }

  const ctx = {
    mapPaymentRef: (value) => mapRef('payment', 'local-pay-', value, 20),
    mapSubscriptionRef: (value) => mapRef('subscription', 'local-sub-', value, 20),
    mapDisputeRef: (value) => mapRef('dispute', 'local-dsp-', value, 20),
    mapRefundRef: (value) => mapRef('refund', 'local-ref-', value, 20),
    mapCheckoutRef: (value) => mapRef('checkout', 'local-co-', value, 20),
    mapSubjectHash: (value) => mapRef('subject', 'local-', value, 58),
    mapRedeemCode,
    localOrigin,
  }

  function redactKnownRow(tableName, row) {
    if (tableName === 'starter_runtime_config') {
      if (isSensitiveRuntimeConfigRow(row)) return null
      return row
    }
    const rule = customRules[tableName] ?? TIER_1_TABLE_RULES[tableName]
    return rule ? rule(row, ctx) : row
  }

  function redactUnknownRow(tableName, row, columns) {
    const out = { ...row }
    for (const col of columns) {
      if (!UNKNOWN_SENSITIVE_COLUMN_RE.test(col.name)) continue
      const current = out[col.name]
      if (current === null || current === undefined) continue
      const key = `${tableName}.${col.name}`
      if (!warnings.has(key)) {
        warnings.add(key)
        stats.unknownColumnsRedacted.push(key)
      }
      if (col.notnull) {
        out[col.name] = typeof current === 'number' ? 0 : `[redacted:${col.name}]`
      } else {
        out[col.name] = null
      }
    }
    return out
  }

  /**
   * Transforms a single row according to L0-L5 policy.
   * Returns `null` when the row must be dropped completely.
   */
  function redactRow(tableName, rawRow, columns = []) {
    if (TIER_0_EMPTY_TABLES.has(tableName)) return null
    if (tableName === 'starter_environment') return null

    let row = redactKnownRow(tableName, { ...rawRow })
    if (row === null) return null

    if (!isKnownTable(tableName)) {
      row = redactUnknownRow(tableName, row, columns)
    }

    const envCol = Object.hasOwn(row, 'environment')
      ? 'environment'
      : Object.hasOwn(TABLE_ENVIRONMENT_COLUMNS, tableName) && Object.hasOwn(row, TABLE_ENVIRONMENT_COLUMNS[tableName])
        ? TABLE_ENVIRONMENT_COLUMNS[tableName]
        : null
    if (!keepEnvironment && envCol && row[envCol] === 'live') {
      row[envCol] = 'test'
      stats.environmentRewrites += 1
    }

    stats.redactedRows += 1
    return row
  }

  return {
    isTier0Table,
    redactRow,
    getStats() {
      return {
        ...stats,
        unknownColumnsRedacted: [...stats.unknownColumnsRedacted],
        mappings: {
          payments: caches.payment.size,
          subscriptions: caches.subscription.size,
          disputes: caches.dispute.size,
          refunds: caches.refund.size,
          checkouts: caches.checkout.size,
          redeemCodes: caches.redeem.size,
        },
      }
    },
  }
}

const TIER_1_TABLE_RULES = {
  starter_users(row) {
    const rawHash = typeof row.login_hash === 'string' ? row.login_hash : ''
    const isDeleted = rawHash.startsWith('deleted:')
    const safeId = String(row.id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'unknown'
    return {
      ...row,
      login_hash: isDeleted ? `deleted:${safeId}` : `local:${safeId}`,
    }
  },
  starter_preferences(row) {
    return {
      ...row,
      display_name: 'Local User',
    }
  },
  starter_benefit_claims(row, ctx) {
    return {
      ...row,
      subject_hash: ctx.mapSubjectHash(row.subject_hash),
    }
  },
  starter_orders(row, ctx) {
    return {
      ...row,
      customer_ref: null,
      checkout_url: null,
      checkout_lock: null,
      checkout_locked_until: null,
      checkout_ref: ctx.mapCheckoutRef(row.checkout_ref),
      subscription_ref: ctx.mapSubscriptionRef(row.subscription_ref),
    }
  },
  starter_charges(row, ctx) {
    return {
      ...row,
      payment_ref: ctx.mapPaymentRef(row.payment_ref),
      subscription_ref: ctx.mapSubscriptionRef(row.subscription_ref),
    }
  },
  starter_refunds(row, ctx) {
    return {
      ...row,
      payment_ref: ctx.mapPaymentRef(row.payment_ref),
      refund_ref: ctx.mapRefundRef(row.refund_ref),
    }
  },
  starter_early_refunds(row, ctx) {
    return {
      ...row,
      payment_ref: ctx.mapPaymentRef(row.payment_ref),
      refund_ref: ctx.mapRefundRef(row.refund_ref),
    }
  },
  starter_payment_disputes(row, ctx) {
    return {
      ...row,
      payment_ref: ctx.mapPaymentRef(row.payment_ref),
      dispute_ref: ctx.mapDisputeRef(row.dispute_ref),
      admin_note: null,
    }
  },
  starter_dispute_freezes(row, ctx) {
    return {
      ...row,
      dispute_payment_ref: ctx.mapPaymentRef(row.dispute_payment_ref),
    }
  },
  starter_user_status(row) {
    return {
      ...row,
      ban_reason: null,
    }
  },
  starter_review_resolutions(row) {
    return {
      ...row,
      note: '[redacted]',
    }
  },
  starter_admin_credit_adjustments(row) {
    return {
      ...row,
      reason: '[redacted]',
    }
  },
  starter_subscription_periods(row, ctx) {
    return {
      ...row,
      subscription_ref: ctx.mapSubscriptionRef(row.subscription_ref),
      conflict_details: row.conflict_details === null || row.conflict_details === undefined ? null : '{}',
    }
  },
  starter_payment_event_details(row) {
    return {
      ...row,
      details: '{}',
    }
  },
  starter_pending_renewals(row, ctx) {
    return {
      ...row,
      payment_ref: ctx.mapPaymentRef(row.payment_ref),
      payload_json: '{}',
    }
  },
  starter_charge_invoices(row) {
    const safeChargeId = encodeURIComponent(String(row.charge_id ?? 'redacted'))
    return {
      ...row,
      receipt_url: `https://receipt.local/redacted/${safeChargeId}`,
    }
  },
  starter_media_jobs(row) {
    return {
      ...row,
      details: '{}',
    }
  },
  starter_redeem_codes(row, ctx) {
    return {
      ...row,
      code: ctx.mapRedeemCode(row.code),
      revoked_by: row.revoked_by ? 'local-admin' : null,
      revoke_reason: row.revoke_reason ? '[redacted]' : null,
    }
  },
  starter_redeem_records(row, ctx) {
    return {
      ...row,
      code: ctx.mapRedeemCode(row.code),
      revoked_by: row.revoked_by ? 'local-admin' : null,
      revoke_reason: row.revoke_reason ? '[redacted]' : null,
    }
  },
}

/**
 * Post-load safety verification run against the shadow SQLite database before atomic swap.
 * Any failure aborts the pull and leaves the existing local shard untouched.
 */
export function verifyRedactedDatabase(db, { localOrigin, keepEnvironment = false }) {
  const existingTables = new Set(
    db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => String(row.name)),
  )
  const violations = []

  for (const table of TIER_0_EMPTY_TABLES) {
    if (!existingTables.has(table)) continue
    const count = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n)
    if (count !== 0) {
      violations.push(`Tier-0 table ${table} must be empty (found ${count} rows).`)
    }
  }

  if (existingTables.has('starter_runtime_config')) {
    const secrets = Number(db.prepare('SELECT COUNT(*) AS n FROM starter_runtime_config WHERE encrypted = 1').get().n)
    if (secrets !== 0) violations.push(`Found ${secrets} encrypted runtime config rows.`)
  }

  if (existingTables.has('starter_orders')) {
    const leaks = Number(
      db.prepare("SELECT COUNT(*) AS n FROM starter_orders WHERE customer_ref IS NOT NULL OR checkout_url IS NOT NULL OR (checkout_ref IS NOT NULL AND checkout_ref NOT LIKE 'local-co-%') OR (subscription_ref IS NOT NULL AND subscription_ref NOT LIKE 'local-sub-%')").get().n,
    )
    if (leaks !== 0) violations.push(`Found ${leaks} unredacted external references in starter_orders.`)
  }

  if (existingTables.has('starter_charges')) {
    const leaks = Number(
      db.prepare("SELECT COUNT(*) AS n FROM starter_charges WHERE payment_ref NOT LIKE 'local-pay-%' OR (subscription_ref IS NOT NULL AND subscription_ref NOT LIKE 'local-sub-%')").get().n,
    )
    if (leaks !== 0) violations.push(`Found ${leaks} unpseudonymized payment/subscription refs in starter_charges.`)
  }

  if (existingTables.has('starter_refunds')) {
    const leaks = Number(
      db.prepare("SELECT COUNT(*) AS n FROM starter_refunds WHERE payment_ref NOT LIKE 'local-pay-%' OR refund_ref NOT LIKE 'local-ref-%'").get().n,
    )
    if (leaks !== 0) violations.push(`Found ${leaks} unpseudonymized refs in starter_refunds.`)
  }

  if (existingTables.has('starter_payment_disputes')) {
    const leaks = Number(
      db.prepare("SELECT COUNT(*) AS n FROM starter_payment_disputes WHERE payment_ref NOT LIKE 'local-pay-%' OR dispute_ref NOT LIKE 'local-dsp-%'").get().n,
    )
    if (leaks !== 0) violations.push(`Found ${leaks} unpseudonymized refs in starter_payment_disputes.`)
  }

  if (existingTables.has('starter_dispute_freezes')) {
    const refLeaks = Number(
      db.prepare("SELECT COUNT(*) AS n FROM starter_dispute_freezes WHERE dispute_payment_ref NOT LIKE 'local-pay-%'").get().n,
    )
    if (refLeaks !== 0) violations.push(`Found ${refLeaks} unpseudonymized payment refs in starter_dispute_freezes.`)
    if (!keepEnvironment) {
      const envLeaks = Number(
        db.prepare("SELECT COUNT(*) AS n FROM starter_dispute_freezes WHERE dispute_environment = 'live'").get().n,
      )
      if (envLeaks !== 0) violations.push(`Found ${envLeaks} unremapped live environment rows in starter_dispute_freezes.`)
    }
  }

  if (existingTables.has('starter_redeem_codes')) {
    const leaks = Number(
      db.prepare("SELECT COUNT(*) AS n FROM starter_redeem_codes WHERE code NOT LIKE 'LOCAL-%'").get().n,
    )
    if (leaks !== 0) violations.push(`Found ${leaks} unpseudonymized codes in starter_redeem_codes.`)
  }

  if (existingTables.has('starter_redeem_records')) {
    const leaks = Number(
      db.prepare("SELECT COUNT(*) AS n FROM starter_redeem_records WHERE code NOT LIKE 'LOCAL-%'").get().n,
    )
    if (leaks !== 0) violations.push(`Found ${leaks} unpseudonymized codes in starter_redeem_records.`)
  }

  if (existingTables.has('starter_benefit_claims')) {
    const leaks = Number(
      db.prepare("SELECT COUNT(*) AS n FROM starter_benefit_claims WHERE subject_hash NOT LIKE 'local-%' OR length(subject_hash) <> 64").get().n,
    )
    if (leaks !== 0) violations.push(`Found ${leaks} unpseudonymized subject hashes in starter_benefit_claims.`)
  }

  if (existingTables.has('starter_environment')) {
    const row = db.prepare('SELECT origin, mode FROM starter_environment WHERE slot = 1').get()
    if (!row || row.origin !== localOrigin || (!keepEnvironment && row.mode !== 'test')) {
      violations.push(`starter_environment mismatch: expected (${localOrigin}, ${keepEnvironment ? '*' : 'test'}).`)
    }
  }

  if (violations.length > 0) {
    throw new Error(`Redaction verification failed:\n- ${violations.join('\n- ')}`)
  }
}

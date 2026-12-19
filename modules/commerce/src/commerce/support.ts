import { AdminOperationError, type AdminDatabase, type AdminPrincipal } from '../admin/control-plane/contracts.ts'
import { TIMELINE_KIND_RANK } from '../admin/timeline.ts'
import type { AdminTimelineProvider, TimelineEvent } from '../kernel/contracts.ts'
import { decryptConfigValue, encryptConfigValue } from '../kernel/runtime-config.ts'
import { likeSearchPattern } from '../lib/sql-like.ts'
import { emailAddress, emailFingerprint, readScopeGuard, scopeGuard, type AccountContext, type IdentityEnv } from './accounts.ts'
import { CommerceError, now, sql, type Database } from './db.ts'
import { renderMailTemplate, resolveMailBrand, resolveMailProvider, sendMailWithFallback } from './mail/index.ts'
import { locale } from './messages.ts'

export type TicketStatus = 'open' | 'pending' | 'resolved' | 'closed'
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent'
export type TicketCategory = 'billing' | 'technical' | 'account' | 'other'

export interface SupportTicketSummary {
  readonly id: string
  readonly userId: string | null
  readonly accountId: string | null
  readonly subject: string
  readonly category: TicketCategory
  readonly priority: TicketPriority
  readonly status: TicketStatus
  readonly locale: string
  readonly hasReplyEmail: boolean
  readonly messageCount: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastReplyAt: number | null
}

export interface SupportTicketMessage {
  readonly id: string
  readonly ticketId: string
  readonly senderRole: 'user' | 'admin' | 'system'
  readonly senderId: string | null
  readonly body: string
  readonly emailNotified: boolean
  readonly createdAt: number
}

const VALID_STATUSES: readonly TicketStatus[] = ['open', 'pending', 'resolved', 'closed']
const VALID_PRIORITIES: readonly TicketPriority[] = ['low', 'normal', 'high', 'urgent']
const VALID_CATEGORIES: readonly TicketCategory[] = ['billing', 'technical', 'account', 'other']

function cleanText(raw: unknown, minLen: number, maxLen: number, errorCode = 'invalid_request'): string {
  if (typeof raw !== 'string') throw new CommerceError(errorCode, 400)
  const trimmed = raw.trim().replace(/\r\n/g, '\n')
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new CommerceError(errorCode, 400)
  }
  return trimmed
}

function cleanSingleLine(raw: unknown, minLen: number, maxLen: number, errorCode = 'invalid_request'): string {
  if (typeof raw !== 'string') throw new CommerceError(errorCode, 400)
  const single = raw.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (single.length < minLen || single.length > maxLen) {
    throw new CommerceError(errorCode, 400)
  }
  return single
}

function readMasterKey(env: Record<string, unknown>): string | null {
  const key = env.RUNTIME_CONFIG_MASTER_KEY
  return typeof key === 'string' && key.length >= 32 ? key : null
}

/**
 * Security invariant:
 * Reply email is ONLY stored encrypted using RUNTIME_CONFIG_MASTER_KEY (>= 32 chars).
 * If no valid master key is present, `reply_email_encrypted` is strictly stored as NULL (never plaintext).
 */
async function encodeReplyEmail(
  env: IdentityEnv & Record<string, unknown>,
  rawEmail: unknown,
): Promise<{ hash: string | null; encrypted: string | null }> {
  if (rawEmail === undefined || rawEmail === null || rawEmail === '') {
    return { hash: null, encrypted: null }
  }
  const normalized = emailAddress(rawEmail)
  const hash = (await emailFingerprint(env, normalized)) ?? null
  const masterKey = readMasterKey(env)
  if (!masterKey) {
    return { hash, encrypted: null }
  }
  const encrypted = await encryptConfigValue(normalized, masterKey)
  return { hash, encrypted }
}

export async function createSupportTicket(
  db: Database,
  env: IdentityEnv & Record<string, unknown>,
  context: AccountContext | null,
  input: {
    subject: unknown
    body: unknown
    category?: unknown
    priority?: unknown
    replyEmail?: unknown
    language?: unknown
  },
): Promise<{ ticketId: string; status: TicketStatus; createdAt: number }> {
  const subject = cleanSingleLine(input.subject, 3, 140)
  const body = cleanText(input.body, 5, 4000)
  const category: TicketCategory =
    typeof input.category === 'string' && (VALID_CATEGORIES as readonly string[]).includes(input.category)
      ? (input.category as TicketCategory)
      : 'other'
  const priority: TicketPriority =
    typeof input.priority === 'string' && (VALID_PRIORITIES as readonly string[]).includes(input.priority)
      ? (input.priority as TicketPriority)
      : 'normal'
  const lang = locale(input.language)

  const { hash, encrypted } = await encodeReplyEmail(env, input.replyEmail)
  const ticketId = crypto.randomUUID()
  const messageId = crypto.randomUUID()
  const ts = now()

  // Strictly D1 db.batch() — never transaction().
  if (context) {
    const guard = scopeGuard(context)
    const results = await db.batch([
      sql(
        db,
        `INSERT INTO starter_support_tickets(
           id, user_id, account_id, reply_email_hash, reply_email_encrypted,
           subject, category, priority, status, locale, created_at, updated_at, last_reply_at
         ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ? WHERE ${guard.condition}`,
        ticketId,
        context.userId,
        context.accountId,
        hash,
        encrypted,
        subject,
        category,
        priority,
        lang,
        ts,
        ts,
        ts,
        ...guard.values,
      ),
      sql(
        db,
        `INSERT INTO starter_support_messages(
           id, ticket_id, sender_role, sender_id, body, email_notified, created_at
         ) SELECT ?, ?, 'user', ?, ?, 0, ? WHERE EXISTS (SELECT 1 FROM starter_support_tickets WHERE id = ?)`,
        messageId,
        ticketId,
        context.userId,
        body,
        ts,
        ticketId,
      ),
    ]) as Array<{ meta: { changes: number } }>
    if (!results[0].meta.changes) throw new CommerceError('scope_changed', 409)
  } else {
    await db.batch([
      sql(
        db,
        `INSERT INTO starter_support_tickets(
           id, user_id, account_id, reply_email_hash, reply_email_encrypted,
           subject, category, priority, status, locale, created_at, updated_at, last_reply_at
         ) VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
        ticketId,
        hash,
        encrypted,
        subject,
        category,
        priority,
        lang,
        ts,
        ts,
        ts,
      ),
      sql(
        db,
        `INSERT INTO starter_support_messages(
           id, ticket_id, sender_role, sender_id, body, email_notified, created_at
         ) VALUES (?, ?, 'user', NULL, ?, 0, ?)`,
        messageId,
        ticketId,
        body,
        ts,
      ),
    ])
  }

  return { ticketId, status: 'open', createdAt: ts }
}

export async function listUserSupportTickets(
  db: Database,
  context: AccountContext,
  limit = 30,
): Promise<SupportTicketSummary[]> {
  const capped = Math.min(Math.max(1, limit), 100)
  const guard = readScopeGuard(context)
  const scopeOk = await sql(db, `SELECT 1 WHERE ${guard.condition}`, ...guard.values).first()
  if (!scopeOk) throw new CommerceError('scope_changed', 409)
  const { results } = await sql(
    db,
    `SELECT t.id, t.user_id AS userId, t.account_id AS accountId, t.subject, t.category,
            t.priority, t.status, t.locale,
            CASE WHEN t.reply_email_encrypted IS NOT NULL THEN 1 ELSE 0 END AS hasReplyEmail,
            (SELECT COUNT(*) FROM starter_support_messages m WHERE m.ticket_id = t.id) AS messageCount,
            t.created_at AS createdAt, t.updated_at AS updatedAt, t.last_reply_at AS lastReplyAt
       FROM starter_support_tickets t
      WHERE t.user_id = ? AND ${guard.condition}
      ORDER BY t.updated_at DESC, t.id DESC
      LIMIT ?`,
    context.userId,
    ...guard.values,
    capped,
  ).all<Omit<SupportTicketSummary, 'hasReplyEmail'> & { hasReplyEmail: number }>()

  return results.map(row => ({
    ...row,
    hasReplyEmail: row.hasReplyEmail === 1,
    messageCount: Number(row.messageCount ?? 0),
  }))
}

export async function getUserSupportTicket(
  db: Database,
  context: AccountContext,
  ticketId: string,
): Promise<{ ticket: SupportTicketSummary; messages: SupportTicketMessage[] }> {
  const guard = readScopeGuard(context)
  const scopeOk = await sql(db, `SELECT 1 WHERE ${guard.condition}`, ...guard.values).first()
  if (!scopeOk) throw new CommerceError('scope_changed', 409)
  const row = await sql(
    db,
    `SELECT t.id, t.user_id AS userId, t.account_id AS accountId, t.subject, t.category,
            t.priority, t.status, t.locale,
            CASE WHEN t.reply_email_encrypted IS NOT NULL THEN 1 ELSE 0 END AS hasReplyEmail,
            (SELECT COUNT(*) FROM starter_support_messages m WHERE m.ticket_id = t.id) AS messageCount,
            t.created_at AS createdAt, t.updated_at AS updatedAt, t.last_reply_at AS lastReplyAt
       FROM starter_support_tickets t
      WHERE t.id = ? AND t.user_id = ? AND ${guard.condition}`,
    ticketId,
    context.userId,
    ...guard.values,
  ).first<Omit<SupportTicketSummary, 'hasReplyEmail'> & { hasReplyEmail: number }>()
  if (!row) throw new CommerceError('not_found', 404)

  const msgs = await sql(
    db,
    `SELECT id, ticket_id AS ticketId, sender_role AS senderRole, sender_id AS senderId,
            body, email_notified AS emailNotified, created_at AS createdAt
       FROM starter_support_messages
      WHERE ticket_id = ?
      ORDER BY created_at ASC, id ASC`,
    ticketId,
  ).all<Omit<SupportTicketMessage, 'emailNotified'> & { emailNotified: number }>()

  return {
    ticket: { ...row, hasReplyEmail: row.hasReplyEmail === 1, messageCount: Number(row.messageCount ?? 0) },
    messages: msgs.results.map(m => ({ ...m, emailNotified: m.emailNotified === 1 })),
  }
}

export async function appendUserSupportMessage(
  db: Database,
  context: AccountContext,
  ticketId: string,
  bodyRaw: unknown,
): Promise<{ messageId: string; status: TicketStatus }> {
  const body = cleanText(bodyRaw, 2, 4000)
  const guard = scopeGuard(context)
  const scopeOk = await sql(db, `SELECT 1 WHERE ${guard.condition}`, ...guard.values).first()
  if (!scopeOk) throw new CommerceError('scope_changed', 409)
  const ticket = await sql(
    db,
    `SELECT id, status FROM starter_support_tickets WHERE id = ? AND user_id = ? AND ${guard.condition}`,
    ticketId,
    context.userId,
    ...guard.values,
  ).first<{ id: string; status: TicketStatus }>()
  if (!ticket) throw new CommerceError('not_found', 404)
  if (ticket.status === 'closed') throw new CommerceError('ticket_closed', 409)

  const messageId = crypto.randomUUID()
  const ts = now()
  const nextStatus: TicketStatus = ticket.status === 'resolved' ? 'open' : ticket.status

  const results = await db.batch([
    sql(
      db,
      `INSERT INTO starter_support_messages(
         id, ticket_id, sender_role, sender_id, body, email_notified, created_at
       ) SELECT ?, ?, 'user', ?, ?, 0, ?
          WHERE ${guard.condition}
            AND EXISTS (SELECT 1 FROM starter_support_tickets WHERE id = ? AND user_id = ? AND status <> 'closed')`,
      messageId,
      ticketId,
      context.userId,
      body,
      ts,
      ...guard.values,
      ticketId,
      context.userId,
    ),
    sql(
      db,
      `UPDATE starter_support_tickets SET status = ?, updated_at = ?, last_reply_at = ?
        WHERE id = ? AND user_id = ? AND status <> 'closed' AND ${guard.condition}`,
      nextStatus,
      ts,
      ts,
      ticketId,
      context.userId,
      ...guard.values,
    ),
  ]) as Array<{ meta: { changes: number } }>
  if (!results[0].meta.changes) throw new CommerceError('scope_changed', 409)

  return { messageId, status: nextStatus }
}

// ── Admin Support Operations ─────────────────────────────────────────────────

export async function listAdminSupportTickets(
  db: AdminDatabase,
  filter: {
    status?: TicketStatus
    priority?: TicketPriority
    category?: TicketCategory
    userId?: string
    search?: string
    page?: number
    pageSize?: number
  },
): Promise<{ items: SupportTicketSummary[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filter.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20))
  const offset = (page - 1) * pageSize

  const conditions: string[] = []
  const params: (string | number | null)[] = []
  if (filter.status) {
    conditions.push('t.status = ?')
    params.push(filter.status)
  }
  if (filter.priority) {
    conditions.push('t.priority = ?')
    params.push(filter.priority)
  }
  if (filter.category) {
    conditions.push('t.category = ?')
    params.push(filter.category)
  }
  if (filter.userId) {
    conditions.push('t.user_id = ?')
    params.push(filter.userId)
  }
  if (filter.search?.trim()) {
    const q = likeSearchPattern(filter.search)
    conditions.push("(t.subject LIKE ? ESCAPE '\\' OR t.id LIKE ? ESCAPE '\\' OR t.user_id LIKE ? ESCAPE '\\')")
    params.push(q, q, q)
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

  const [countRow, rowsRes] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS total FROM starter_support_tickets t ${where}`).bind(...params).first<{ total: number }>(),
    db
      .prepare(
        `SELECT t.id, t.user_id AS userId, t.account_id AS accountId, t.subject, t.category,
                t.priority, t.status, t.locale,
                CASE WHEN t.reply_email_encrypted IS NOT NULL THEN 1 ELSE 0 END AS hasReplyEmail,
                (SELECT COUNT(*) FROM starter_support_messages m WHERE m.ticket_id = t.id) AS messageCount,
                t.created_at AS createdAt, t.updated_at AS updatedAt, t.last_reply_at AS lastReplyAt
           FROM starter_support_tickets t
           ${where}
          ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'pending' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END ASC,
                   t.updated_at DESC, t.id DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all<Omit<SupportTicketSummary, 'hasReplyEmail'> & { hasReplyEmail: number }>(),
  ])

  return {
    items: rowsRes.results.map(r => ({
      ...r,
      hasReplyEmail: r.hasReplyEmail === 1,
      messageCount: Number(r.messageCount ?? 0),
    })),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  }
}

export async function getAdminSupportTicket(
  db: AdminDatabase,
  ticketId: string,
): Promise<{ ticket: SupportTicketSummary; messages: SupportTicketMessage[] }> {
  const row = await db
    .prepare(
      `SELECT t.id, t.user_id AS userId, t.account_id AS accountId, t.subject, t.category,
              t.priority, t.status, t.locale,
              CASE WHEN t.reply_email_encrypted IS NOT NULL THEN 1 ELSE 0 END AS hasReplyEmail,
              (SELECT COUNT(*) FROM starter_support_messages m WHERE m.ticket_id = t.id) AS messageCount,
              t.created_at AS createdAt, t.updated_at AS updatedAt, t.last_reply_at AS lastReplyAt
         FROM starter_support_tickets t
        WHERE t.id = ?`,
    )
    .bind(ticketId)
    .first<Omit<SupportTicketSummary, 'hasReplyEmail'> & { hasReplyEmail: number }>()
  if (!row) {
    throw new AdminOperationError('ticket_not_found', 'Support ticket not found', 404)
  }

  const msgs = await db
    .prepare(
      `SELECT id, ticket_id AS ticketId, sender_role AS senderRole, sender_id AS senderId,
              body, email_notified AS emailNotified, created_at AS createdAt
         FROM starter_support_messages
        WHERE ticket_id = ?
        ORDER BY created_at ASC, id ASC`,
    )
    .bind(ticketId)
    .all<Omit<SupportTicketMessage, 'emailNotified'> & { emailNotified: number }>()

  return {
    ticket: { ...row, hasReplyEmail: row.hasReplyEmail === 1, messageCount: Number(row.messageCount ?? 0) },
    messages: msgs.results.map(m => ({ ...m, emailNotified: m.emailNotified === 1 })),
  }
}

export async function replyAdminSupportTicket(
  db: AdminDatabase,
  env: IdentityEnv & Record<string, unknown>,
  principal: AdminPrincipal,
  input: {
    ticketId: string
    body: string
    status?: TicketStatus
    sendEmail?: boolean
  },
): Promise<{
  messageId: string
  status: TicketStatus
  emailNotified: boolean
  auditId: string
}> {
  const trimmedBody = input.body.trim().replace(/\r\n/g, '\n')
  if (trimmedBody.length < 2 || trimmedBody.length > 4000) {
    throw new AdminOperationError('invalid_reply', 'Reply body must be between 2 and 4000 characters', 400)
  }

  const existing = await db
    .prepare(
      `SELECT id, subject, status, locale, reply_email_encrypted AS replyEmailEncrypted
         FROM starter_support_tickets WHERE id = ?`,
    )
    .bind(input.ticketId)
    .first<{
      id: string
      subject: string
      status: TicketStatus
      locale: string
      replyEmailEncrypted: string | null
    }>()
  if (!existing) {
    throw new AdminOperationError('ticket_not_found', 'Support ticket not found', 404)
  }

  const nextStatus: TicketStatus =
    input.status && (VALID_STATUSES as readonly string[]).includes(input.status)
      ? input.status
      : existing.status === 'open'
        ? 'pending'
        : existing.status
  const messageId = crypto.randomUUID()
  const auditId = crypto.randomUUID()
  const ts = Math.floor(Date.now() / 1000)

  // Atomic commit of message + ticket status + immutable audit log via D1 db.batch().
  await db.batch([
    db
      .prepare(
        `INSERT INTO starter_support_messages(
           id, ticket_id, sender_role, sender_id, body, email_notified, created_at
         ) VALUES (?, ?, 'admin', ?, ?, 0, ?)`,
      )
      .bind(messageId, existing.id, principal.actorId, trimmedBody, ts),
    db
      .prepare('UPDATE starter_support_tickets SET status = ?, updated_at = ?, last_reply_at = ? WHERE id = ?')
      .bind(nextStatus, ts, ts, existing.id),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'ticket_reply', 'ticket', ?, ?, ?)`,
      )
      .bind(auditId, principal.actorId, existing.id, JSON.stringify({ messageId, status: nextStatus }), ts),
  ])

  let emailNotified = false
  if (input.sendEmail !== false && existing.replyEmailEncrypted) {
    const masterKey = readMasterKey(env)
    const provider = resolveMailProvider(env)
    if (masterKey && provider && env.COMMERCE_EMAIL_FROM && env.COMMERCE_ORIGIN) {
      try {
        const recipient = await decryptConfigValue(existing.replyEmailEncrypted, masterKey)
        const lang = locale(existing.locale)
        const ticketUrl = new URL('/account/support', env.COMMERCE_ORIGIN)
        ticketUrl.searchParams.set('ticket', existing.id)
        ticketUrl.searchParams.set('lang', lang)
        const excerpt = trimmedBody.length > 280 ? `${trimmedBody.slice(0, 277)}...` : trimmedBody
        const brand = await resolveMailBrand(env as unknown as Record<string, unknown>, db as unknown as Database)
        const rendered = renderMailTemplate('ticket_reply', lang, {
          actionUrl: ticketUrl.href,
          code: excerpt,
          actorLabel: existing.subject,
          ...brand,
        })
        const safeTicketSubject = existing.subject.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 72)
        const delivery = await sendMailWithFallback(env, {
          from: env.COMMERCE_EMAIL_FROM,
          to: recipient,
          subject: `${rendered.subject.replace(/[\r\n]+/g, ' ')}: ${safeTicketSubject}`,
          text: rendered.text,
          html: rendered.html,
        })
        if (delivery.delivered) {
          emailNotified = true
          await db
            .prepare('UPDATE starter_support_messages SET email_notified = 1 WHERE id = ?')
            .bind(messageId)
            .run()
        }
      } catch {
        // Email failure never rolls back the persisted ticket reply.
        emailNotified = false
      }
    }
  }

  return { messageId, status: nextStatus, emailNotified, auditId }
}

export async function updateAdminSupportTicketStatus(
  db: AdminDatabase,
  principal: AdminPrincipal,
  ticketId: string,
  status: TicketStatus,
  priority?: TicketPriority,
): Promise<{ id: string; status: TicketStatus; priority: TicketPriority; auditId: string }> {
  if (!(VALID_STATUSES as readonly string[]).includes(status)) {
    throw new AdminOperationError('invalid_status', 'Unsupported ticket status', 400)
  }
  const existing = await db
    .prepare('SELECT id, status, priority FROM starter_support_tickets WHERE id = ?')
    .bind(ticketId)
    .first<{ id: string; status: TicketStatus; priority: TicketPriority }>()
  if (!existing) {
    throw new AdminOperationError('ticket_not_found', 'Support ticket not found', 404)
  }
  const nextPriority =
    priority && (VALID_PRIORITIES as readonly string[]).includes(priority) ? priority : existing.priority
  const ts = Math.floor(Date.now() / 1000)
  const auditId = crypto.randomUUID()

  await db.batch([
    db
      .prepare('UPDATE starter_support_tickets SET status = ?, priority = ?, updated_at = ? WHERE id = ?')
      .bind(status, nextPriority, ts, existing.id),
    db
      .prepare(
        `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
         VALUES (?, ?, 'ticket_status_update', 'ticket', ?, ?, ?)`,
      )
      .bind(
        auditId,
        principal.actorId,
        existing.id,
        JSON.stringify({ from: existing.status, to: status, priority: nextPriority }),
        ts,
      ),
  ])

  return { id: existing.id, status, priority: nextPriority, auditId }
}

export const supportTimelineProvider: AdminTimelineProvider = {
  id: 'support.tickets',
  kindRank: TIMELINE_KIND_RANK.support_ticket,
  supportedKinds: ['support_ticket'],
  async fetchEvents(query, env): Promise<TimelineEvent[]> {
    const db = env.COMMERCE_DB as AdminDatabase | undefined
    if (!db || typeof db.prepare !== 'function') return []
    const conditions = ['user_id = ?']
    const params: (string | number | null)[] = [query.userId]
    if (typeof query.boundaryMs === 'number') {
      if (query.direction === 'desc') {
        conditions.push('created_at <= ?')
        params.push(Math.ceil(query.boundaryMs / 1000))
      } else {
        conditions.push('created_at >= ?')
        params.push(Math.floor(query.boundaryMs / 1000))
      }
    }
    const order = query.direction === 'desc' ? 'DESC' : 'ASC'
    try {
      const { results } = await db
        .prepare(
          `SELECT id, subject, category, priority, status, created_at AS createdAt
             FROM starter_support_tickets
            WHERE ${conditions.join(' AND ')}
            ORDER BY created_at ${order}, id ${order}
            LIMIT ?`,
        )
        .bind(...params, query.limit)
        .all<{
          id: string
          subject: string
          category: string
          priority: string
          status: string
          createdAt: number
        }>()

      return results.map<TimelineEvent>(row => ({
        id: `ticket:${row.id}`,
        kind: 'support_ticket',
        timestampMs: row.createdAt * 1000,
        title: `Support ticket: ${row.subject}`,
        summary: `${row.category} · ${row.priority} · ${row.status}`,
        href: `/admin/tickets?ticket=${encodeURIComponent(row.id)}`,
        meta: { ticketId: row.id, category: row.category, priority: row.priority, status: row.status },
      }))
    } catch {
      return []
    }
  },
}

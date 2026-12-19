import {
  AdminOperationError,
  defineAdminOperation,
  type AdminDatabase,
  type AdminPrincipal,
  type ErasedAdminOperationSpec,
} from '../admin/control-plane/contracts.ts'
import { enumOf, int, optional, str, strictObject } from '../admin/control-plane/schema.ts'
import { TIMELINE_KIND_RANK } from '../admin/timeline.ts'
import type { AdminTimelineProvider, TimelineEvent } from '../kernel/contracts.ts'
import { likeSearchPattern } from '../lib/sql-like.ts'
import type { D1, MediaEnv, MediaStatus } from './contracts.ts'
import { MediaStore, type Job } from './store.ts'

export interface AdminMediaJobSummary {
  readonly id: string
  readonly taskId: string | null
  readonly accountId: string
  readonly taskKey: string
  readonly kind: string
  readonly status: MediaStatus
  readonly units: number
  readonly step: number
  readonly total: number
  readonly issue: string | null
  readonly hasCompensation: boolean
  readonly canRetry: boolean
  readonly canCancel: boolean
  readonly revision: number
  readonly nextAt: number
  readonly createdAt: number
}

const TERMINAL_STATUSES: ReadonlySet<MediaStatus> = new Set(['succeeded', 'failed', 'canceled'])
const NON_CANCELABLE_STATUSES: ReadonlySet<MediaStatus> = new Set([
  'succeeded',
  'failed',
  'canceled',
  'settling',
  'releasing',
])

function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /no such table:\s*(?:main\.)?starter_/i.test(error.message)
}

function toSummary(job: Job): AdminMediaJobSummary {
  const issue = job.details.issue ?? null
  const hasCompensation = Boolean(job.details.compensation)
  // Only `needs_review` jobs with an active `taskId` and no settled compensation can be safely re-queued
  // (terminal `failed` jobs have already released their credit reservation and require a fresh user submission).
  const canRetry =
    job.status === 'needs_review' &&
    Boolean(job.taskId) &&
    !hasCompensation &&
    issue !== 'spent_deliverable_missing'
  const canCancel =
    !NON_CANCELABLE_STATUSES.has(job.status) &&
    !(job.status === 'needs_review' && hasCompensation)
  return {
    id: job.id,
    taskId: job.taskId,
    accountId: job.accountId,
    taskKey: job.taskKey,
    kind: job.details.input?.kind ?? 'unknown',
    status: job.status,
    units: job.units,
    step: job.details.step ?? 0,
    total: job.details.total ?? 0,
    issue,
    hasCompensation,
    canRetry,
    canCancel,
    revision: job.revision,
    nextAt: job.nextAt,
    createdAt: job.createdAt,
  }
}

export async function listAdminMediaJobs(
  db: AdminDatabase | null,
  input: {
    status?: MediaStatus
    accountId?: string
    search?: string
    page?: number
    pageSize?: number
  },
) {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25))
  const offset = (page - 1) * pageSize
  if (!db) {
    return {
      items: [] as AdminMediaJobSummary[],
      total: 0,
      page,
      pageSize,
      statusCounts: {} as Record<string, number>,
      issueStats: [] as Array<{ issue: string; count: number }>,
    }
  }

  try {
    const conditions: string[] = []
    const params: (string | number | null)[] = []
    if (input.status) {
      conditions.push('status = ?')
      params.push(input.status)
    }
    if (input.accountId?.trim()) {
      conditions.push('account_id = ?')
      params.push(input.accountId.trim())
    }
    if (input.search?.trim()) {
      const like = likeSearchPattern(input.search.trim().slice(0, 120))
      conditions.push("(id LIKE ? ESCAPE '\\' OR task_id LIKE ? ESCAPE '\\' OR account_id LIKE ? ESCAPE '\\' OR task_key LIKE ? ESCAPE '\\')")
      params.push(like, like, like, like)
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

    const [countRow, rowsRes, statusRes, issueRes] = await Promise.all([
      db.prepare(`SELECT COUNT(*) AS total FROM starter_media_jobs ${where}`).bind(...params).first<{ total: number }>(),
      db
        .prepare(
          `SELECT id, task_id AS taskId, account_id AS accountId, task_key AS taskKey,
                  input_hash AS inputHash, status, units, details, revision, next_at AS nextAt, created_at AS createdAt
             FROM starter_media_jobs
             ${where}
            ORDER BY created_at DESC, id DESC
            LIMIT ? OFFSET ?`,
        )
        .bind(...params, pageSize, offset)
        .all<Omit<Job, 'details'> & { details: string }>(),
      db
        .prepare('SELECT status, COUNT(*) AS count FROM starter_media_jobs GROUP BY status')
        .bind()
        .all<{ status: string; count: number }>(),
      db
        .prepare(
          `SELECT json_extract(details, '$.issue') AS issue, COUNT(*) AS count
             FROM starter_media_jobs
            WHERE json_extract(details, '$.issue') IS NOT NULL
            GROUP BY issue ORDER BY count DESC LIMIT 15`,
        )
        .bind()
        .all<{ issue: string; count: number }>(),
    ])

    const items = rowsRes.results.map(row => {
      const parsed: Job = { ...row, details: JSON.parse(row.details) as Job['details'] }
      return toSummary(parsed)
    })
    const statusCounts: Record<string, number> = {}
    for (const s of statusRes.results) {
      statusCounts[s.status] = Number(s.count ?? 0)
    }
    return {
      items,
      total: Number(countRow?.total ?? 0),
      page,
      pageSize,
      statusCounts,
      issueStats: issueRes.results.map(i => ({ issue: i.issue, count: Number(i.count ?? 0) })),
    }
  } catch (error) {
    if (isMissingTable(error)) {
      return { items: [], total: 0, page, pageSize, statusCounts: {}, issueStats: [] }
    }
    throw error
  }
}

export async function getAdminMediaJob(db: AdminDatabase | null, jobId: string) {
  if (!db) throw new AdminOperationError('database_unavailable', 'Media database is not bound', 503)
  const store = new MediaStore(db as unknown as D1)
  const job = await store.get(jobId)
  if (!job) throw new AdminOperationError('job_not_found', 'Media job not found', 404)
  return {
    summary: toSummary(job),
    files: Object.keys(job.details.files ?? {}),
    stage: job.details.stage ?? null,
    compensation: job.details.compensation ?? null,
    issue: job.details.issue ?? null,
  }
}

export async function retryAdminMediaJob(
  db: AdminDatabase | null,
  env: MediaEnv,
  principal: AdminPrincipal,
  jobId: string,
  reason: string,
  auditDb: AdminDatabase | null = db,
) {
  if (!db) throw new AdminOperationError('database_unavailable', 'Media database is not bound', 503)
  const trimmedReason = reason.trim()
  if (trimmedReason.length < 2 || trimmedReason.length > 200) {
    throw new AdminOperationError('invalid_reason', 'Reason must be 2..200 characters', 400)
  }
  const store = new MediaStore(db as unknown as D1)
  const job = await store.get(jobId)
  if (!job) throw new AdminOperationError('job_not_found', 'Media job not found', 404)

  if (job.status !== 'needs_review') {
    throw new AdminOperationError(
      'job_not_retryable',
      `Job in status '${job.status}' cannot be re-queued (only needs_review jobs with an active credit hold can be resumed).`,
      409,
    )
  }
  if (!job.taskId) {
    throw new AdminOperationError(
      'job_missing_task_id',
      'Job has no active taskId / credit hold to resume; the user must submit a new request.',
      409,
    )
  }
  if (job.details.compensation || job.details.issue === 'spent_deliverable_missing') {
    throw new AdminOperationError(
      'job_requires_manual_compensation',
      'Jobs with settled credit compensation issues cannot be automatically retried',
      409,
    )
  }

  // Verify the linked Commerce task still holds credits before resuming.
  if (auditDb) {
    try {
      const taskRow = await auditDb
        .prepare('SELECT state FROM starter_tasks WHERE id = ?')
        .bind(job.taskId)
        .first<{ state: string }>()
      if (taskRow && taskRow.state !== 'held') {
        throw new AdminOperationError(
          'job_hold_not_active',
          `Cannot retry job because linked task reservation is already '${taskRow.state}'.`,
          409,
        )
      }
    } catch (error) {
      if (error instanceof AdminOperationError) throw error
      if (!isMissingTable(error)) throw error
    }
  }

  const nowMs = Date.now()
  const nowSec = Math.floor(nowMs / 1000)
  const updated = await store.update(job, {
    status: job.details.stage?.providerId ? 'processing' : 'queued',
    nextAt: nowMs,
    details: {
      ...job.details,
      issue: undefined,
      final: undefined,
      stage: job.details.stage?.providerId ? job.details.stage : undefined,
    },
  })
  if (!updated?.taskId) {
    throw new AdminOperationError('job_revision_conflict', 'Media job changed concurrently; please refresh and retry', 409)
  }

  let enqueued = false
  if (env.MEDIA_QUEUE && typeof env.MEDIA_QUEUE.send === 'function') {
    // Queue consumer (`media/entry.ts`) looks up jobs by `taskId`, never `job.id`.
    await env.MEDIA_QUEUE.send(updated.taskId)
    enqueued = true
  }

  const auditId = crypto.randomUUID()
  const targetAuditDb = auditDb ?? db
  await targetAuditDb
    .prepare(
      `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
       VALUES (?, ?, 'media_job_retry', 'media_job', ?, ?, ?)`,
    )
    .bind(
      auditId,
      principal.actorId,
      updated.id,
      JSON.stringify({ previousStatus: job.status, taskId: updated.taskId, enqueued, reason: trimmedReason }),
      nowSec,
    )
    .run()
    .catch(() => {})

  return { ok: true, job: toSummary(updated), enqueued, auditId }
}

export async function cancelAdminMediaJob(
  db: AdminDatabase | null,
  principal: AdminPrincipal,
  jobId: string,
  reason: string,
  env?: MediaEnv,
  auditDb: AdminDatabase | null = db,
) {
  if (!db) throw new AdminOperationError('database_unavailable', 'Media database is not bound', 503)
  const trimmedReason = reason.trim()
  if (trimmedReason.length < 2 || trimmedReason.length > 200) {
    throw new AdminOperationError('invalid_reason', 'Reason must be 2..200 characters', 400)
  }
  const store = new MediaStore(db as unknown as D1)
  const job = await store.get(jobId)
  if (!job) throw new AdminOperationError('job_not_found', 'Media job not found', 404)
  if (TERMINAL_STATUSES.has(job.status)) {
    throw new AdminOperationError('job_already_terminal', `Job is already in terminal state '${job.status}'`, 409)
  }
  if (
    NON_CANCELABLE_STATUSES.has(job.status) ||
    (job.status === 'needs_review' && Boolean(job.details.compensation))
  ) {
    throw new AdminOperationError(
      'job_not_cancelable',
      `Job in status '${job.status}' cannot be canceled while settlement/release or compensation is in progress.`,
      409,
    )
  }

  const nowMs = Date.now()
  const nowSec = Math.floor(nowMs / 1000)
  // Align strictly with `MediaService.cancel()`:
  // Jobs holding a reserved `taskId` MUST transition to `'releasing'` (with `final: 'canceled'`) and enqueue `taskId`
  // so `MediaService.complete()` releases the user's held credits instead of stranding them forever.
  const nextStatus: MediaStatus = job.taskId
    ? 'releasing'
    : job.status === 'reserving'
      ? 'reserving'
      : 'canceled'
  const updated = await store.update(job, {
    status: nextStatus,
    nextAt: nowMs,
    details: {
      ...job.details,
      final: 'canceled',
      issue: 'admin_canceled',
    },
  })
  if (!updated) {
    throw new AdminOperationError('job_revision_conflict', 'Media job changed concurrently; please refresh', 409)
  }

  let enqueuedRelease = false
  if (updated.taskId && env?.MEDIA_QUEUE && typeof env.MEDIA_QUEUE.send === 'function') {
    await env.MEDIA_QUEUE.send(updated.taskId)
    enqueuedRelease = true
  }

  const auditId = crypto.randomUUID()
  const targetAuditDb = auditDb ?? db
  await targetAuditDb
    .prepare(
      `INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created)
       VALUES (?, ?, 'media_job_cancel', 'media_job', ?, ?, ?)`,
    )
    .bind(
      auditId,
      principal.actorId,
      updated.id,
      JSON.stringify({
        previousStatus: job.status,
        nextStatus: updated.status,
        taskId: updated.taskId,
        enqueuedRelease,
        reason: trimmedReason,
      }),
      nowSec,
    )
    .run()
    .catch(() => {})

  return { ok: true, job: toSummary(updated), enqueuedRelease, auditId }
}

export const mediaJobsTimelineProvider: AdminTimelineProvider = {
  id: 'media.jobs',
  kindRank: TIMELINE_KIND_RANK.media_job,
  supportedKinds: ['media_job'],
  async fetchEvents(query, env): Promise<TimelineEvent[]> {
    const db = (env.MEDIA_OWNER_DB ?? env.MEDIA_DB ?? env.COMMERCE_DB) as AdminDatabase | undefined
    if (!db || typeof db.prepare !== 'function') return []

    const accountList = [
      ...new Set([
        ...(query.accountIds ?? []),
        ...(query.accountId ? [query.accountId] : []),
      ].filter(Boolean)),
    ]

    // `starter_media_jobs.created_at` is stored in Unix milliseconds (not seconds).
    const boundaryCond =
      typeof query.boundaryMs === 'number'
        ? query.direction === 'desc'
          ? 'created_at <= ?'
          : 'created_at >= ?'
        : null
    const boundaryParam = typeof query.boundaryMs === 'number' ? Math.trunc(query.boundaryMs) : null
    const order = query.direction === 'desc' ? 'DESC' : 'ASC'

    type MediaRow = { id: string; status: string; units: number; details: string; createdAt: number }

    try {
      let mergedRows: MediaRow[] = []
      if (accountList.length > 0) {
        // Chunk IN (...) clauses to <= 80 bound parameters to stay safely below D1's 100-parameter cap.
        const chunkSize = 80
        for (let i = 0; i < accountList.length; i += chunkSize) {
          const chunk = accountList.slice(i, i + chunkSize)
          const placeholders = chunk.map(() => '?').join(', ')
          const conditions = [`account_id IN (${placeholders})`]
          const params: (string | number | null)[] = [...chunk]
          if (boundaryCond && boundaryParam !== null) {
            conditions.push(boundaryCond)
            params.push(boundaryParam)
          }
          const { results } = await db
            .prepare(
              `SELECT id, status, units, details, created_at AS createdAt
                 FROM starter_media_jobs
                WHERE ${conditions.join(' AND ')}
                ORDER BY created_at ${order}, id ${order}
                LIMIT ?`,
            )
            .bind(...params, query.limit)
            .all<MediaRow>()
          mergedRows.push(...results)
        }
        if (accountList.length > chunkSize) {
          mergedRows.sort((a, b) => {
            const cmp = a.createdAt - b.createdAt || a.id.localeCompare(b.id)
            return query.direction === 'desc' ? -cmp : cmp
          })
          mergedRows = mergedRows.slice(0, query.limit)
        }
      } else if (db === env.COMMERCE_DB) {
        const conditions = ['account_id IN (SELECT account_id FROM starter_members WHERE user_id = ?)']
        const params: (string | number | null)[] = [query.userId]
        if (boundaryCond && boundaryParam !== null) {
          conditions.push(boundaryCond)
          params.push(boundaryParam)
        }
        const { results } = await db
          .prepare(
            `SELECT id, status, units, details, created_at AS createdAt
               FROM starter_media_jobs
              WHERE ${conditions.join(' AND ')}
              ORDER BY created_at ${order}, id ${order}
              LIMIT ?`,
          )
          .bind(...params, query.limit)
          .all<MediaRow>()
        mergedRows = results
      } else {
        // Separate MEDIA_DB without supplied accountIds cannot join Commerce starter_members.
        return []
      }

      return mergedRows.map<TimelineEvent>(row => {
        let kind = 'media'
        let issue: string | undefined
        try {
          const parsed = JSON.parse(row.details) as { input?: { kind?: string }; issue?: string }
          kind = parsed.input?.kind ?? 'media'
          issue = parsed.issue
        } catch {
          // ignore malformed details
        }
        return {
          id: `media:${row.id}`,
          kind: 'media_job',
          timestampMs: row.createdAt,
          kindRank: TIMELINE_KIND_RANK.media_job,
          title: `Media job (${kind})`,
          summary: issue ? `${row.units} credits · ${row.status} · ${issue}` : `${row.units} credits · ${row.status}`,
          href: `/admin/media-jobs?search=${encodeURIComponent(row.id)}`,
          meta: { jobId: row.id, kind, units: row.units, status: row.status },
        }
      })
    } catch {
      return []
    }
  },
}

const MEDIA_STATUS_VALUES = [
  'reserving',
  'queued',
  'processing',
  'needs_review',
  'settling',
  'releasing',
  'succeeded',
  'failed',
  'canceled',
] as const

const listJobsSchema = strictObject({
  status: optional(enumOf(MEDIA_STATUS_VALUES)),
  accountId: optional(str({ max: 128 })),
  search: optional(str({ max: 120 })),
  page: optional(int({ min: 1, max: 100000 })),
  pageSize: optional(int({ min: 1, max: 100 })),
})
const idSchema = strictObject({ id: str({ min: 1, max: 128 }) })
const jobActionSchema = strictObject({
  id: str({ min: 1, max: 128 }),
  reason: str({ min: 2, max: 200 }),
})

export const mediaAdminOperations: readonly ErasedAdminOperationSpec[] = [
  defineAdminOperation({
    id: 'media.jobs.list',
    group: 'media',
    mode: 'read',
    risk: 'low',
    capability: 'admin.media.read',
    summary: 'List AI and media jobs',
    description: 'Paginate media pipeline jobs with status totals and failure issue distribution.',
    http: { method: 'GET', path: '/api/admin/media-jobs' },
    inputSchema: listJobsSchema.jsonSchema,
    parseInput: listJobsSchema.parse,
    async execute(input, ctx) {
      return listAdminMediaJobs(ctx.mediaDb ?? ctx.db, input)
    },
  }),

  defineAdminOperation({
    id: 'media.jobs.get',
    group: 'media',
    mode: 'read',
    risk: 'low',
    capability: 'admin.media.read',
    summary: 'Get media job detail',
    description: 'Read stage, output asset keys, and error diagnostics for a single media job.',
    http: { method: 'GET', path: '/api/admin/media-jobs/:id' },
    inputSchema: idSchema.jsonSchema,
    parseInput: idSchema.parse,
    async execute(input, ctx) {
      return getAdminMediaJob(ctx.mediaDb ?? ctx.db, input.id)
    },
  }),

  defineAdminOperation({
    id: 'media.jobs.retry',
    group: 'media',
    mode: 'write',
    risk: 'medium',
    openWorld: true,
    capability: 'admin.media.write',
    summary: 'Resume needs_review media job',
    description: 'Safely re-queue a needs_review media job with an active credit hold using optimistic revision CAS.',
    http: { method: 'POST', path: '/api/admin/media-jobs/:id/retry' },
    inputSchema: jobActionSchema.jsonSchema,
    parseInput: jobActionSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      return retryAdminMediaJob(
        ctx.mediaDb ?? ctx.db,
        ctx.env as unknown as MediaEnv,
        ctx.principal,
        input.id,
        input.reason,
        ctx.db ?? ctx.mediaDb,
      )
    },
  }),

  defineAdminOperation({
    id: 'media.jobs.cancel',
    group: 'media',
    mode: 'write',
    risk: 'medium',
    capability: 'admin.media.write',
    summary: 'Cancel active media job',
    description: 'Transition a cancelable media job into credit release via optimistic revision CAS with an audit trail.',
    http: { method: 'POST', path: '/api/admin/media-jobs/:id/cancel' },
    inputSchema: jobActionSchema.jsonSchema,
    parseInput: jobActionSchema.parse,
    extractTargetId: input => input.id,
    async execute(input, ctx) {
      return cancelAdminMediaJob(
        ctx.mediaDb ?? ctx.db,
        ctx.principal,
        input.id,
        input.reason,
        ctx.env as unknown as MediaEnv,
        ctx.db ?? ctx.mediaDb,
      )
    },
  }),
]

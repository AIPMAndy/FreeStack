import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  formatWaitlistCsv,
  MemoryWaitlistStore,
  sanitizeCsvCell,
} from '../modules/marketing/src/marketing/waitlist-store.ts'
import { issueAdminConfirmToken } from '../template/src/admin/auth.ts'
import { handleAdminApiRequest } from '../template/src/admin/control-plane/http-adapter.ts'
import { createAdminOperationRegistry } from '../template/src/admin/operations/index.ts'
import { baseAdminOperations } from '../template/src/admin/operations/base-operations.ts'
import {
  cancelAdminMediaJob,
  mediaAdminOperations,
  mediaJobsTimelineProvider,
  retryAdminMediaJob,
} from '../template/src/media/admin-jobs.ts'

test('waitlist CSV export neutralizes spreadsheet formula injection (CWE-1236)', async () => {
  assert.equal(sanitizeCsvCell('=cmd|"/c calc"!A0'), '"\'=cmd|""/c calc""!A0"')
  assert.equal(sanitizeCsvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)")
  assert.equal(sanitizeCsvCell('-1+1'), "'-1+1")
  assert.equal(sanitizeCsvCell('@HYPERLINK("http://evil")'), '"\'@HYPERLINK(""http://evil"")"')
  assert.equal(sanitizeCsvCell('normal@example.com'), 'normal@example.com')

  const store = new MemoryWaitlistStore()
  await store.subscribe({
    email: 'alice@example.com',
    emailHash: 'h1',
    source: '=IMPORTXML("https://evil.test")',
    locale: 'en',
    createdAt: 1_750_000_000_000,
  })
  const listed = await store.list({ maskEmail: true })
  assert.equal(listed.items[0].email, 'al***@example.com')

  const csv = formatWaitlistCsv((await store.list({ maskEmail: false })).items)
  assert.match(csv, /'=IMPORTXML/)
})

test('admin HTTP adapter enforces origin, confirm token for high-risk writes, and unique operation registry', async t => {
  const registry = createAdminOperationRegistry(mediaAdminOperations)
  assert.ok(registry.listAll().length >= baseAdminOperations.length + mediaAdminOperations.length)

  const sqlite = new DatabaseSync(':memory:')
  t.after(() => sqlite.close())
  for (const file of [
    '0001_identity.sql',
    '0002_billing.sql',
    '0003_dodo_portal.sql',
    '0004_account_settings.sql',
    '0005_resources.sql',
    '0006_auth_and_audit.sql',
    '0007_integrity_and_verification.sql',
    '0008_consistency_and_hardening.sql',
    '0009_admin_platform.sql',
  ]) {
    sqlite.exec(readFileSync(new URL(`../modules/commerce/commerce/migrations/${file}`, import.meta.url), 'utf8'))
  }
  sqlite.exec(readFileSync(new URL('../template/media/migrations/0001_media_jobs.sql', import.meta.url), 'utf8'))
  sqlite.prepare("INSERT INTO starter_environment VALUES (1, 'https://admin.example.test', 'test')").run()
  sqlite.prepare("INSERT INTO starter_users(id, login_hash, email_verified) VALUES ('u-1', 'h-1', 1)").run()

  const wrap = (query, values = []) => {
    const stmt = sqlite.prepare(query)
    return {
      bind: (...next) => wrap(query, next),
      first: async () => stmt.get(...values) ?? null,
      all: async () => ({ results: stmt.all(...values) }),
      run: async () => ({ meta: { changes: Number(stmt.run(...values).changes) } }),
    }
  }
  const db = {
    prepare: q => wrap(q),
    batch: async stmts => {
      sqlite.exec('BEGIN')
      try {
        const res = []
        for (const s of stmts) res.push(await s.run())
        sqlite.exec('COMMIT')
        return res
      } catch (e) {
        sqlite.exec('ROLLBACK')
        throw e
      }
    },
  }

  const secret = 'x'.repeat(40)
  const env = {
    COMMERCE_DB: db,
    COMMERCE_ORIGIN: 'https://admin.example.test',
    COMMERCE_MODE: 'test',
    DEMO_MODE: 'false',
    COMMERCE_AUTH_SECRET: secret,
    A7S_DOMAIN: 'admin.example.test',
    A7S_ADMIN_AUTH: 'account',
    A7S_OWNER_EMAIL: 'owner@example.test',
  }
  const mockAccounts = {
    async resolveAccount() {
      return { source: 'session', kind: 'personal', role: 'owner', userId: 'u-1', emailVerified: true }
    },
    async reviewAuthorized() {
      return true
    },
  }

  // 1. Session endpoint issues confirmToken and capability list.
  const sessionRes = await handleAdminApiRequest({
    request: new Request('https://admin.example.test/api/admin/session', {
      headers: { Cookie: 'starter_account=tok' },
    }),
    env,
    registry,
    accounts: mockAccounts,
    installedModules: ['a7s', 'media'],
  })
  assert.equal(sessionRes.status, 200)
  const sessionData = await sessionRes.json()
  assert.equal(sessionData.principal.kind, 'human_owner')
  assert.ok(sessionData.confirmToken)

  // 2. High-risk settings write without X-Owner-Confirm-Token must fail with 403.
  const missingTokenRes = await handleAdminApiRequest({
    request: new Request('https://admin.example.test/api/admin/settings', {
      method: 'PUT',
      headers: {
        Origin: 'https://admin.example.test',
        Cookie: 'starter_account=tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: { BRAND_NAME: 'Blocked Without Token' } }),
    }),
    env,
    registry,
    accounts: mockAccounts,
  })
  assert.equal(missingTokenRes.status, 403)

  // 3. Cross-origin write must fail even with valid token.
  const validToken = await issueAdminConfirmToken(env, 'owner:u-1')
  const crossOriginRes = await handleAdminApiRequest({
    request: new Request('https://admin.example.test/api/admin/settings', {
      method: 'PUT',
      headers: {
        Origin: 'https://evil.example.test',
        Cookie: 'starter_account=tok',
        'X-Owner-Confirm-Token': validToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: { BRAND_NAME: 'Cross Origin' } }),
    }),
    env,
    registry,
    accounts: mockAccounts,
  })
  assert.equal(crossOriginRes.status, 403)

  // 4. Same-origin write with valid confirm token succeeds.
  const okRes = await handleAdminApiRequest({
    request: new Request('https://admin.example.test/api/admin/settings', {
      method: 'PUT',
      headers: {
        Origin: 'https://admin.example.test',
        Cookie: 'starter_account=tok',
        'X-Owner-Confirm-Token': validToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: { BRAND_NAME: 'Verified Save' } }),
    }),
    env,
    registry,
    accounts: mockAccounts,
  })
  assert.equal(okRes.status, 200)

  // 5. Canonical operation IDs & MCP tool names (zero redundant admin_ prefix, rbac.permissions.update present).
  const ids = new Set(registry.listAll().map(op => op.id))
  for (const requiredId of [
    'rbac.permissions.update',
    'rbac.roles.assign',
    'rbac.roles.unassign',
    'notify.test',
  ]) {
    assert.ok(ids.has(requiredId), `Expected operation ${requiredId} to be registered`)
  }
  for (const op of registry.listAll()) {
    assert.equal(op.mcpName, op.id.replaceAll('.', '_'), `Operation ${op.id} must use canonical mcpName`)
  }
})

test('media jobs admin actions preserve millisecond timeline, release credits on cancel, and enqueue taskId on retry', async t => {
  const mediaSqlite = new DatabaseSync(':memory:')
  const auditSqlite = new DatabaseSync(':memory:')
  t.after(() => {
    mediaSqlite.close()
    auditSqlite.close()
  })

  mediaSqlite.exec(readFileSync(new URL('../template/media/migrations/0001_media_jobs.sql', import.meta.url), 'utf8'))
  for (const file of [
    '0001_identity.sql',
    '0002_billing.sql',
    '0003_dodo_portal.sql',
    '0004_account_settings.sql',
    '0005_resources.sql',
    '0006_auth_and_audit.sql',
    '0007_integrity_and_verification.sql',
    '0008_consistency_and_hardening.sql',
    '0009_admin_platform.sql',
  ]) {
    auditSqlite.exec(readFileSync(new URL(`../modules/commerce/commerce/migrations/${file}`, import.meta.url), 'utf8'))
  }

  const wrapSqlite = sqlite => {
    const prep = (query, values = []) => {
      const stmt = sqlite.prepare(query)
      return {
        bind: (...next) => prep(query, next),
        first: async () => stmt.get(...values) ?? null,
        all: async () => ({ results: stmt.all(...values) }),
        run: async () => ({ meta: { changes: Number(stmt.run(...values).changes) } }),
      }
    }
    return { prepare: q => prep(q), batch: async stmts => Promise.all(stmts.map(s => s.run())) }
  }
  const mediaDb = wrapSqlite(mediaSqlite)
  const auditDb = wrapSqlite(auditSqlite)

  const createdMs = 1_760_000_000_456
  mediaSqlite
    .prepare(
      `INSERT INTO starter_media_jobs(id, task_id, account_id, task_key, input_hash, status, units, details, revision, next_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run('job-review-1', 'task-held-1', 'acc-media-1', 'k-1', 'a'.repeat(64), 'needs_review', 10, JSON.stringify({ input: { kind: 'image' }, step: 0, total: 1, files: {}, source: {} }), createdMs, createdMs)
  mediaSqlite
    .prepare(
      `INSERT INTO starter_media_jobs(id, task_id, account_id, task_key, input_hash, status, units, details, revision, next_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run('job-failed-1', 'task-rel-1', 'acc-media-1', 'k-2', 'b'.repeat(64), 'failed', 10, JSON.stringify({ input: { kind: 'image' }, step: 0, total: 1, files: {}, source: {} }), createdMs, createdMs)
  mediaSqlite
    .prepare(
      `INSERT INTO starter_media_jobs(id, task_id, account_id, task_key, input_hash, status, units, details, revision, next_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run('job-proc-1', 'task-held-2', 'acc-media-1', 'k-3', 'c'.repeat(64), 'processing', 10, JSON.stringify({ input: { kind: 'image' }, step: 0, total: 1, files: {}, source: {} }), createdMs, createdMs)
  mediaSqlite
    .prepare(
      `INSERT INTO starter_media_jobs(id, task_id, account_id, task_key, input_hash, status, units, details, revision, next_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run('job-settle-1', 'task-settle-1', 'acc-media-1', 'k-4', 'd'.repeat(64), 'settling', 10, JSON.stringify({ input: { kind: 'image' }, step: 1, total: 1, files: {}, source: {} }), createdMs, createdMs)

  // 1. Millisecond timeline on separate MEDIA_DB using supplied accountIds (zero starter_members join).
  const events = await mediaJobsTimelineProvider.fetchEvents(
    { userId: 'u-media', accountIds: ['acc-media-1'], direction: 'desc', boundaryMs: createdMs + 500, limit: 10 },
    { MEDIA_DB: mediaDb, COMMERCE_DB: auditDb },
  )
  assert.equal(events.length, 4)
  assert.equal(events[0].timestampMs, createdMs)

  const queuedPayloads = []
  const env = { MEDIA_QUEUE: { async send(msg) { queuedPayloads.push(msg) } } }
  const owner = {
    kind: 'human_owner',
    actorId: 'owner:media',
    roles: ['super_admin'],
    capabilities: new Set(['*']),
    authMethod: 'account_session',
    isEnvOwner: true,
  }

  // 2. Retry rejects already-failed jobs, resumes needs_review by enqueuing taskId (not job.id), and logs audit in auditDb.
  await assert.rejects(
    retryAdminMediaJob(mediaDb, env, owner, 'job-failed-1', 'Should reject failed', auditDb),
    /cannot be re-queued/i,
  )
  const retried = await retryAdminMediaJob(mediaDb, env, owner, 'job-review-1', 'Resume provider poll', auditDb)
  assert.equal(retried.enqueued, true)
  assert.deepEqual(queuedPayloads, ['task-held-1'])

  // 3. Cancel blocks settling jobs and transitions processing jobs with taskId to 'releasing' + enqueues taskId.
  await assert.rejects(
    cancelAdminMediaJob(mediaDb, owner, 'job-settle-1', 'Block settling cancel', env, auditDb),
    /cannot be canceled/i,
  )
  const canceled = await cancelAdminMediaJob(mediaDb, owner, 'job-proc-1', 'Release held credits safely', env, auditDb)
  assert.equal(canceled.job.status, 'releasing')
  assert.equal(canceled.enqueuedRelease, true)
  assert.deepEqual(queuedPayloads, ['task-held-1', 'task-held-2'])

  // Verify audit entries landed in separate primary auditDb.
  const auditCount = auditSqlite.prepare('SELECT COUNT(*) AS cnt FROM starter_admin_audit').get()
  assert.equal(auditCount.cnt, 2)
})

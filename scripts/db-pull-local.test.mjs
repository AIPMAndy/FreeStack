import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { runCli } from '../template/scripts/db-pull-local.mjs'
import {
  createRedactor,
  isSensitiveRuntimeConfigRow,
  isTier0Table,
  TIER_0_EMPTY_TABLES,
  verifyRedactedDatabase,
} from '../template/scripts/db-pull/redactor.mjs'
import {
  atomicSwapShard,
  pullRemoteToLocalShadow,
  recoverInterruptedSwap,
  resolvePersistRoot,
  withFsRetry,
} from '../template/scripts/db-pull/shadow-builder.mjs'
import {
  assertStringParams,
  buildPullPlan,
  createRemoteD1Reader,
} from '../template/scripts/db-pull/source-d1.mjs'
import {
  formatSqlLiteral,
  parseQuotedSqlLiteral,
  splitSqlStatements,
} from '../template/scripts/db-pull/sql-lexer.mjs'

const MIGRATION_DIRS = [
  'modules/commerce/commerce/migrations',
  'template/migrations',
  'template/media/migrations',
  'modules/marketing/marketing/migrations',
]

function buildSeededRemoteDb() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')
  for (const dir of MIGRATION_DIRS) {
    const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()
    for (const file of files) {
      db.exec(readFileSync(join(dir, file), 'utf8'))
    }
  }
  db.exec('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);')
  for (const file of readdirSync('modules/commerce/commerce/migrations').filter((f) => f.endsWith('.sql')).sort()) {
    db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(file)
  }

  // Create custom app_* table with sensitive columns to verify L5 fail-closed sniffing.
  db.exec('CREATE TABLE app_leads (id TEXT PRIMARY KEY, contact_email TEXT NOT NULL, note TEXT, client_ip TEXT);')
  db.prepare('INSERT INTO app_leads VALUES (?, ?, ?, ?)').run('lead-1', 'vip@customer.example', 'hello', '203.0.113.10')

  // Environment marker: live production origin.
  db.prepare("INSERT INTO starter_environment(slot, origin, mode) VALUES (1, 'https://prod.example.com', 'live')").run()

  // Seed identity, Tier-0 secrets, orders, charges, ledger, refunds, disputes, redeem codes, invoices, media jobs.
  db.prepare('INSERT INTO starter_users(id, login_hash, email_verified) VALUES (?, ?, 1)').run('usr-1', 'prod-secret-hash-1')
  db.prepare('INSERT INTO starter_users(id, login_hash, email_verified) VALUES (?, ?, 0)').run('usr-del', 'deleted:prod-del-hash')
  db.prepare('INSERT INTO starter_preferences(user_id, display_name, low_balance, revision) VALUES (?, ?, 1, 2)').run('usr-1', 'Alice Real Name')
  db.prepare("INSERT INTO starter_accounts(id, kind, personal_user) VALUES ('acct-1', 'personal', 'usr-1')").run()
  db.prepare("INSERT INTO starter_members(account_id, user_id, role) VALUES ('acct-1', 'usr-1', 'owner')").run()

  // Tier-0 sensitive records that must NEVER appear locally.
  db.prepare("INSERT INTO starter_sessions(token_hash, user_id, account_id, revision, expires) VALUES ('sess-live-1', 'usr-1', 'acct-1', 0, 9999999999)").run()
  db.prepare("INSERT INTO starter_runtime_config(key, value, encrypted, updated_at) VALUES ('STRIPE_SECRET_KEY', 'enc:v1:live-cipher', 1, 1700000000)").run()
  db.prepare("INSERT INTO starter_runtime_config(key, value, encrypted, updated_at) VALUES ('OPS_NOTIFY_TELEGRAM_BOT_TOKEN', '123:live', 0, 1700000000)").run()
  db.prepare("INSERT INTO starter_runtime_config(key, value, encrypted, updated_at) VALUES ('BRAND_NAME', 'Acme Live', 0, 1700000000)").run()
  db.prepare("INSERT INTO starter_login_links(token_hash, login_hash, expires) VALUES ('lnk-1', 'prod-secret-hash-1', 9999999999)").run()
  db.prepare("INSERT INTO starter_admin_audit(id, actor, action, target_type, target_id, detail, created) VALUES ('aud-1', 'owner@prod.example', 'grant', 'order', 'ord-1', 'internal note', 1700000000)").run()
  db.prepare("INSERT INTO starter_rate_limits(rate_key, window_start, hit_count, expires_at) VALUES ('rl-1', 1700000000, 5, 1700000600)").run()
  db.prepare("INSERT INTO starter_admin_view_as_sessions(id, token_hash, admin_actor_id, admin_user_id, admin_session_hash, target_user_id, target_account_id, reason, created_at, expires_at) VALUES ('va-1', ?, 'usr-1', 'usr-1', 'sess-live-1', 'usr-1', 'acct-1', 'debug', 1700000000, 1700000900)").run('a'.repeat(64))

  // Live order + charge + ledger + refund + dispute + redeem.
  db.prepare(`INSERT INTO starter_orders(
    id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units,
    minor_amount, currency, allow_discount, status, created, checkout_ref, checkout_url, customer_ref, subscription_ref, subscription_status
  ) VALUES (
    'ord-1', 'acct-1', 'usr-1', 'req-key-000000001', 'stripe', 'live', 'pro-monthly', 'price_live_1', 'subscription', 500,
    2900, 'USD', 0, 'paid', 1700000000, 'cs_live_123', 'https://checkout.stripe.com/live/123', 'cus_live_123', 'sub_live_123', 'active'
  )`).run()
  // Also insert a test-mode order to verify sourceEnv='live' prevents PK collisions.
  db.prepare(`INSERT INTO starter_orders(
    id, account_id, buyer_id, request_key, provider, environment, sku, product_ref, kind, units,
    minor_amount, currency, allow_discount, status, created, checkout_ref, checkout_url, customer_ref, subscription_ref, subscription_status
  ) VALUES (
    'ord-test-ignore', 'acct-1', 'usr-1', 'req-key-000000002', 'stripe', 'test', 'pro-monthly', 'price_test_1', 'subscription', 500,
    2900, 'USD', 0, 'paid', 1700000001, 'cs_test_999', 'https://checkout.stripe.com/test/999', 'cus_test_999', 'sub_test_999', 'active'
  )`).run()
  db.prepare(`INSERT INTO starter_charges(
    id, order_id, provider, environment, payment_ref, cycle_ref, minor_amount, currency, period_start, period_end, units, subscription_ref, refunded
  ) VALUES (
    'chg-1', 'ord-1', 'stripe', 'live', 'pi_live_real_999', 'cycle-1', 2900, 'USD', 1700000000, 1702592000, 500, 'sub_live_123', 0
  )`).run()
  db.prepare(`INSERT INTO starter_credit_batches(id, account_id, units, starts, expires, revoked) VALUES ('chg-1', 'acct-1', 500, 1700000000, 1702592000, 0)`).run()
  // starter_grant_batch trigger already inserted the single grant row in starter_credit_ledger.
  db.prepare(`INSERT INTO starter_refunds(provider, environment, refund_ref, payment_ref, amount, currency, full_confirmed, status, created)
    VALUES ('stripe', 'live', 're_live_123', 'pi_live_real_999', 500, 'USD', 0, 'applied', 1700000100)`).run()
  db.prepare(`INSERT INTO starter_payment_disputes(
    provider, environment, payment_ref, dispute_ref, charge_id, order_id, account_id, status, dispute_amount, currency, stage, reason, upstream_status,
    reclaim_applied, reclaimed_credits, shortfall_credits, upstream_at_ms, source_event_ref, admin_note, created_at, updated_at
  ) VALUES (
    'stripe', 'live', 'pi_live_real_999', 'dp_live_123', 'chg-1', 'ord-1', 'acct-1', 'open', 2900, 'USD', 'formal', 'fraudulent', 'needs_response',
    0, 0, 0, 1700000200000, 'evt_live_dp_1', 'Call customer at 555-0100', 1700000200, 1700000200
  )`).run()
  db.prepare(`INSERT INTO starter_dispute_freezes(
    charge_id, dispute_provider, dispute_environment, dispute_payment_ref, window_id, created_window, previous_window_status, created_at
  ) VALUES ('chg-1', 'stripe', 'live', 'pi_live_real_999', NULL, 1, NULL, 1700000200)`).run()
  db.prepare(`INSERT INTO starter_user_status(user_id, banned_at, banned_until, ban_reason, deleted_at)
    VALUES ('usr-del', 1700000000, NULL, 'Customer email alice@prod.example', NULL)`).run()
  db.prepare(`INSERT INTO starter_review_resolutions(kind, provider, environment, ref, resolved_by, note, resolved_at)
    VALUES ('exception', 'stripe', 'live', 'evt_live_dp_1', 'admin', 'Call customer at 555-0199', 1700000250)`).run()
  db.prepare(`INSERT INTO starter_admin_credit_adjustments(id, account_id, delta, balance_before, balance_after, reason, actor, ref_id, created)
    VALUES ('adj-1', 'acct-1', 10, 500, 510, 'Courtesy credit for alice@prod.example', 'admin', 'ref-adj-1', 1700000260)`).run()
  db.prepare(`INSERT INTO starter_payment_events(provider, environment, event_ref, received) VALUES ('stripe', 'live', 'evt_live_dp_1', 1700000200)`).run()
  db.prepare(`INSERT INTO starter_payment_event_details(provider, environment, event_ref, details, recorded_at) VALUES ('stripe', 'live', 'evt_live_dp_1', '{"customer_email":"alice@live.example"}', '2026-01-01T00:00:00Z')`).run()
  db.prepare(`INSERT INTO starter_charge_invoices(charge_id, provider, environment, receipt_url, document_kind, fetched_at) VALUES ('chg-1', 'stripe', 'live', 'https://pay.stripe.com/receipts/live-secret', 'receipt', 1700000050)`).run()
  db.prepare(`INSERT INTO starter_subscription_periods(order_id, subscription_ref, cycle_ref, starts, expires, observed_at, conflict_details) VALUES ('ord-1', 'sub_live_123', 'cycle-1', 1700000000, 1702592000, 1700000000, '{"note":"raw"}')`).run()
  db.prepare(`INSERT INTO starter_redeem_batches(batch_no, name, kind, credits, total_codes, environment, created_by, created_at, updated_at) VALUES ('B-1', 'Launch', 'credits', 100, 2, 'live', 'admin', 1700000000, 1700000000)`).run()
  db.prepare(`INSERT INTO starter_redeem_codes(code, batch_no, status, created_at) VALUES ('LIVE-ABCD-1234-EFGH', 'B-1', 'available', 1700000000)`).run()
  db.prepare(`INSERT INTO starter_redeem_codes(code, batch_no, status, redeemed_by_user_id, redeemed_account_id, redeemed_at, created_at) VALUES ('LIVE-USED-5678-IJKL', 'B-1', 'redeemed', 'usr-1', 'acct-1', 1700000010, 1700000000)`).run()
  db.prepare(`INSERT INTO starter_redeem_records(id, batch_no, code, user_id, account_id, account_kind, kind, order_id, charge_id, credits_granted, status, created_at) VALUES ('rr-1', 'B-1', 'LIVE-USED-5678-IJKL', 'usr-1', 'acct-1', 'personal', 'credits', 'ord-1', 'chg-1', 100, 'applied', 1700000010)`).run()
  db.prepare(`INSERT INTO starter_media_jobs(id, task_id, account_id, task_key, input_hash, status, units, details, revision, next_at, created_at) VALUES ('mj-1', 't-1', 'acct-1', 'k-1', 'h-1', 'done', 10, '{"prompt":"private secret","signedUrl":"https://r2.example/sig"}', 1, 0, 1700000000)`).run()
  db.prepare(`INSERT INTO starter_benefit_claims(benefit_code, subject_hash, user_id, account_id, order_id, charge_id, units, created_at) VALUES ('signup_bonus', ?, 'usr-1', 'acct-1', 'ord-1', 'chg-1', 20, 1700000000)`).run('b'.repeat(64))

  return db
}

function createFakeCf(remoteDb, { shardName = 'abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234.sqlite', remoteErrorOnce = null } = {}) {
  let injectedOnce = false
  const calls = []
  return {
    calls,
    run(args) {
      calls.push(args)
      if (args[0] !== 'd1' || args[1] !== 'raw') throw new Error(`Unexpected cf command: ${args.join(' ')}`)
      const dbId = args[2]
      const isLocal = args.includes('--local')
      const persistIdx = args.indexOf('--persist-to')
      const persistTo = persistIdx >= 0 ? args[persistIdx + 1] : null
      const sqlIdx = args.indexOf('--sql')
      const sqlText = sqlIdx >= 0 ? args[sqlIdx + 1] : ''

      if (isLocal) {
        const objDir = join(persistTo, 'v3', 'd1', 'miniflare-D1DatabaseObject')
        mkdirSync(objDir, { recursive: true })
        const meta = join(objDir, 'metadata.sqlite')
        if (!existsSync(meta)) {
          const mdb = new DatabaseSync(meta)
          mdb.exec('CREATE TABLE IF NOT EXISTS _cf_ALARM (id INTEGER PRIMARY KEY);')
          mdb.close()
        }
        const shardPath = join(objDir, shardName)
        const ldb = new DatabaseSync(shardPath)
        try {
          const stmt = ldb.prepare(sqlText)
          const rows = stmt.all().map((row) => Object.values(row))
          const columns = rows.length ? Object.keys(stmt.get() ?? {}) : []
          return [{ success: true, results: { columns, rows }, meta: { dbId } }]
        } finally {
          ldb.close()
        }
      }

      if (remoteErrorOnce && !injectedOnce && remoteErrorOnce(sqlText)) {
        injectedOnce = true
        throw new Error('Response too large: payload limit exceeded')
      }

      const stmt = remoteDb.prepare(sqlText)
      const objRows = stmt.all()
      const columns = objRows.length ? Object.keys(objRows[0]) : []
      const rows = objRows.map((row) => columns.map((col) => row[col]))
      return [{ success: true, results: { columns, rows } }]
    },
  }
}

test('sql-lexer preserves BEGIN TRANSACTION inside comments/strings and parses quote() literals losslessly', () => {
  const script = [
    '-- comment mentioning BEGIN TRANSACTION',
    'BEGIN TRANSACTION;',
    "INSERT INTO demo VALUES ('BEGIN TRANSACTION; it''s ok');",
    'CREATE TRIGGER trg AFTER INSERT ON demo BEGIN INSERT INTO audit VALUES (NEW.id); END;',
    'COMMIT;',
  ].join('\n')
  const parts = splitSqlStatements(script)
  assert.equal(parts.length, 2)
  assert.match(parts[0], /BEGIN TRANSACTION; it''s ok/)
  assert.match(parts[1], /^CREATE TRIGGER trg/)

  // Verify round-trip across all 16 SQL migration files in the repo.
  for (const dir of MIGRATION_DIRS) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      const raw = readFileSync(join(dir, file), 'utf8')
      const split = splitSqlStatements(raw)
      assert.ok(split.length > 0, file)
      const wholeDb = new DatabaseSync(':memory:')
      const splitDb = new DatabaseSync(':memory:')
      if (dir === 'modules/commerce/commerce/migrations') {
        for (const prev of readdirSync(dir).filter((f) => f.endsWith('.sql') && f < file).sort()) {
          wholeDb.exec(readFileSync(join(dir, prev), 'utf8'))
          splitDb.exec(readFileSync(join(dir, prev), 'utf8'))
        }
      }
      wholeDb.exec(raw)
      for (const s of split) splitDb.exec(s)
      const schemaQuery = "SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
      assert.deepEqual(splitDb.prepare(schemaQuery).all(), wholeDb.prepare(schemaQuery).all(), `${dir}/${file}`)
      wholeDb.close()
      splitDb.close()
    }
  }

  assert.equal(parseQuotedSqlLiteral('NULL'), null)
  assert.equal(parseQuotedSqlLiteral("'it''s ok'"), "it's ok")
  assert.equal(parseQuotedSqlLiteral('-42'), -42)
  assert.equal(parseQuotedSqlLiteral('0.30000000000000004'), 0.30000000000000004)
  assert.deepEqual(parseQuotedSqlLiteral("X'00FF'"), Uint8Array.from([0, 255]))
  assert.equal(formatSqlLiteral("it's"), "'it''s'")
  assert.equal(formatSqlLiteral(Uint8Array.from([0, 255])), "X'00FF'")
})

test('source-d1 enforces string-only params and auto-halves page size on oversized response', () => {
  assert.deepEqual(assertStringParams(['a', '123']), ['a', '123'])
  assert.throws(() => assertStringParams([42]), /serialized as strings/)

  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT);')
  for (let i = 1; i <= 5; i++) {
    db.prepare('INSERT INTO items VALUES (?, ?)').run(i, `row-${i}`)
  }
  const fake = createFakeCf(db, {
    remoteErrorOnce: (sql) => sql.includes('LIMIT 4'),
  })
  const reader = createRemoteD1Reader({ cf: fake.run, dbId: randomUUID(), pageSize: 4 })
  const cols = reader.listTableColumns('items')
  const rows = []
  const res = reader.readTableRows('items', cols, {
    onPage: (page) => rows.push(...page),
  })
  assert.equal(res.fetched, 5)
  assert.equal(rows.length, 5)
  assert.ok(fake.calls.some((args) => args.includes('SELECT quote("id") AS c0, quote("label") AS c1, rowid AS __rid FROM "items" ORDER BY rowid ASC LIMIT 2')))
  db.close()
})

test('db:pull-local redacts Tier-0/Tier-1, avoids trigger double-grant, isolates sibling shards & R2, and rejects --no-redact', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'a7s-db-pull-test-'))
  const remoteDb = buildSeededRemoteDb()
  const fake = createFakeCf(remoteDb)
  const localDbId = randomUUID()
  const remoteDbId = randomUUID()
  const persistRoot = join(workDir, '.cloudflare', 'state')
  const objDir = join(persistRoot, 'v3', 'd1', 'miniflare-D1DatabaseObject')
  const r2File = join(persistRoot, 'v3', 'r2', 'bucket', 'asset.bin')
  const siblingShard = join(objDir, 'sibling999999999999999999999999999999999999999999999999999999999.sqlite')

  try {
    mkdirSync(objDir, { recursive: true })
    mkdirSync(join(persistRoot, 'v3', 'r2', 'bucket'), { recursive: true })
    writeFileSync(r2File, 'keep-my-r2-file')
    const sdb = new DatabaseSync(siblingShard)
    sdb.exec('CREATE TABLE keep_me (id INTEGER PRIMARY KEY); INSERT INTO keep_me VALUES (7);')
    sdb.close()

    // Mandatory redaction cannot be bypassed.
    await assert.rejects(
      () => runCli(['--from-db', remoteDbId, '--profile', 'test', '--yes', '--no-redact'], {
        cwd: workDir,
        cfFactory: async () => fake.run,
        verifyProfileFn: () => 'acct',
      }),
      /permanently forbidden/,
    )

    // --plan writes zero local data.
    const planReader = createRemoteD1Reader({ cf: fake.run, dbId: remoteDbId })
    const plan = buildPullPlan(planReader, {
      isTier0Table,
      sourceEnv: 'live',
      localOrigin: 'http://127.0.0.1:5173',
    })
    assert.ok(plan.skippedTables.includes('starter_sessions'))
    assert.ok(plan.skippedTables.includes('starter_runtime_config'))
    assert.ok(plan.skippedTables.includes('starter_admin_view_as_sessions'))
    assert.equal(plan.tables.find((t) => t.table === 'starter_dispute_freezes')?.plannedRows, 1)
    assert.ok(plan.totalPlannedRows > 0)

    // Run full shadow pull.
    const redactor = createRedactor({ localOrigin: 'http://127.0.0.1:5173' })
    const result = pullRemoteToLocalShadow({
      cwd: workDir,
      cf: fake.run,
      remoteReader: planReader,
      redactor,
      localDbId,
      localOrigin: 'http://127.0.0.1:5173',
      sourceEnv: 'live',
      linkLocalPreviewAccountId: 'acct-1',
    })

    // Staging directory removed cleanly.
    const d1DirEntries = readdirSync(join(persistRoot, 'v3', 'd1'))
    assert.equal(d1DirEntries.some((n) => n.startsWith('.pull-staging-')), false)

    // Sibling D1 shard and R2 file remain completely untouched.
    assert.equal(readFileSync(r2File, 'utf8'), 'keep-my-r2-file')
    const checkSibling = new DatabaseSync(siblingShard, { readOnly: true })
    assert.equal(checkSibling.prepare('SELECT id FROM keep_me').get().id, 7)
    checkSibling.close()

    // Inspect resulting local shard.
    const localDb = new DatabaseSync(result.targetFile, { readOnly: true })
    assert.equal(localDb.prepare('PRAGMA foreign_key_check').all().length, 0)
    assert.equal(Object.values(localDb.prepare('PRAGMA integrity_check').get())[0], 'ok')
    verifyRedactedDatabase(localDb, { localOrigin: 'http://127.0.0.1:5173' })

    // All 30 Tier-0 tables must have 0 rows.
    for (const t of TIER_0_EMPTY_TABLES) {
      const exists = localDb.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?").get(t)
      if (!exists) continue
      assert.equal(Number(localDb.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n), 0, t)
    }

    // Trigger-free load: starter_credit_ledger MUST still have exactly 1 grant row (no double-grant!).
    assert.equal(Number(localDb.prepare("SELECT COUNT(*) AS n FROM starter_credit_ledger WHERE batch_id = 'chg-1' AND action = 'grant'").get().n), 1)
    assert.equal(Number(localDb.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='trigger'").get().n), 37)

    // Consistent environment rewrite + sourceEnv='live' filtering (test order excluded).
    const orders = localDb.prepare('SELECT * FROM starter_orders').all()
    assert.equal(orders.length, 1)
    assert.equal(orders[0].environment, 'test')
    assert.equal(orders[0].customer_ref, null)
    assert.equal(orders[0].checkout_url, null)
    assert.match(orders[0].checkout_ref, /^local-co-/)
    assert.match(orders[0].subscription_ref, /^local-sub-/)

    // Consistent cross-table pseudonymization of payment_ref / subscription_ref / dispute_ref / redeem codes.
    const charge = localDb.prepare('SELECT payment_ref, subscription_ref FROM starter_charges WHERE id = ?').get('chg-1')
    const refund = localDb.prepare('SELECT payment_ref, refund_ref, environment FROM starter_refunds').get()
    const dispute = localDb.prepare('SELECT payment_ref, dispute_ref, admin_note, environment FROM starter_payment_disputes').get()
    const period = localDb.prepare('SELECT subscription_ref, conflict_details FROM starter_subscription_periods').get()
    assert.match(charge.payment_ref, /^local-pay-/)
    assert.equal(charge.payment_ref, refund.payment_ref)
    assert.equal(charge.payment_ref, dispute.payment_ref)
    assert.equal(charge.subscription_ref, orders[0].subscription_ref)
    assert.equal(charge.subscription_ref, period.subscription_ref)
    assert.match(dispute.dispute_ref, /^local-dsp-/)
    assert.equal(dispute.admin_note, null)
    assert.equal(refund.environment, 'test')
    assert.equal(dispute.environment, 'test')
    assert.equal(period.conflict_details, '{}')

    // starter_dispute_freezes must be filtered by --source-env, remapped live -> test, and aligned with payment_ref.
    const freezes = localDb.prepare('SELECT charge_id, dispute_environment, dispute_payment_ref FROM starter_dispute_freezes').all()
    assert.equal(freezes.length, 1)
    assert.equal(freezes[0].charge_id, 'chg-1')
    assert.equal(freezes[0].dispute_environment, 'test')
    assert.equal(freezes[0].dispute_payment_ref, dispute.payment_ref)
    assert.equal(freezes[0].dispute_payment_ref, charge.payment_ref)
    assert.notEqual(freezes[0].dispute_payment_ref, 'pi_live_real_999')

    // Free-text admin notes/reasons are redacted.
    assert.equal(localDb.prepare("SELECT ban_reason FROM starter_user_status WHERE user_id = 'usr-del'").get().ban_reason, null)
    assert.equal(localDb.prepare("SELECT note FROM starter_review_resolutions WHERE ref = 'evt_live_dp_1'").get().note, '[redacted]')
    assert.equal(localDb.prepare("SELECT reason FROM starter_admin_credit_adjustments WHERE id = 'adj-1'").get().reason, '[redacted]')

    // buildPullPlan and buildShadowShard must filter starter_dispute_freezes by dispute_environment under --source-env.
    const envFilterDb = new DatabaseSync(':memory:')
    envFilterDb.exec('CREATE TABLE starter_dispute_freezes (charge_id TEXT PRIMARY KEY, dispute_provider TEXT NOT NULL, dispute_environment TEXT NOT NULL, dispute_payment_ref TEXT NOT NULL, created_at INTEGER NOT NULL);')
    envFilterDb.prepare("INSERT INTO starter_dispute_freezes VALUES ('c-live', 'stripe', 'live', 'pi_live_secret', 1700000000)").run()
    envFilterDb.prepare("INSERT INTO starter_dispute_freezes VALUES ('c-test', 'stripe', 'test', 'pi_test_secret', 1700000001)").run()
    const envFilterCf = createFakeCf(envFilterDb)
    const envFilterReader = createRemoteD1Reader({ cf: envFilterCf.run, dbId: randomUUID() })
    const livePlan = buildPullPlan(envFilterReader, { isTier0Table, sourceEnv: 'live', localOrigin: 'http://127.0.0.1:5173' })
    const testPlan = buildPullPlan(envFilterReader, { isTier0Table, sourceEnv: 'test', localOrigin: 'http://127.0.0.1:5173' })
    assert.equal(livePlan.tables.find((t) => t.table === 'starter_dispute_freezes')?.plannedRows, 1)
    assert.equal(testPlan.tables.find((t) => t.table === 'starter_dispute_freezes')?.plannedRows, 1)
    assert.ok(envFilterCf.calls.some((args) => args.some((a) => typeof a === 'string' && a.includes('"dispute_environment" = \'live\''))))
    assert.ok(envFilterCf.calls.some((args) => args.some((a) => typeof a === 'string' && a.includes('"dispute_environment" = \'test\''))))
    envFilterDb.close()

    // verifyRedactedDatabase must reject unredacted dispute_payment_ref or unremapped live dispute_environment.
    const badFreezeDb = new DatabaseSync(':memory:')
    badFreezeDb.exec('CREATE TABLE starter_dispute_freezes (charge_id TEXT PRIMARY KEY, dispute_environment TEXT NOT NULL, dispute_payment_ref TEXT NOT NULL);')
    badFreezeDb.prepare("INSERT INTO starter_dispute_freezes VALUES ('c1', 'test', 'pi_3RealSecret123')").run()
    assert.throws(
      () => verifyRedactedDatabase(badFreezeDb, { localOrigin: 'http://127.0.0.1:5173' }),
      /unpseudonymized payment refs in starter_dispute_freezes/,
    )
    badFreezeDb.exec("DELETE FROM starter_dispute_freezes; INSERT INTO starter_dispute_freezes VALUES ('c2', 'live', 'local-pay-0123456789abcdef0123');")
    assert.throws(
      () => verifyRedactedDatabase(badFreezeDb, { localOrigin: 'http://127.0.0.1:5173' }),
      /unremapped live environment rows in starter_dispute_freezes/,
    )
    badFreezeDb.close()

    const codes = localDb.prepare('SELECT code, status FROM starter_redeem_codes ORDER BY status').all()
    const record = localDb.prepare('SELECT code FROM starter_redeem_records').get()
    assert.ok(codes.every((c) => c.code.startsWith('LOCAL-')))
    assert.equal(record.code, codes.find((c) => c.status === 'redeemed').code)

    // Unknown app_* table sensitive columns are redacted fail-closed.
    const lead = localDb.prepare('SELECT * FROM app_leads').get()
    assert.equal(lead.contact_email, '[redacted:contact_email]')
    assert.equal(lead.client_ip, null)
    assert.equal(lead.note, 'hello')
    assert.deepEqual(result.redactionStats.unknownColumnsRedacted.sort(), ['app_leads.client_ip', 'app_leads.contact_email'])

    // Login hash redaction + tombstone preservation + local preview link.
    const users = localDb.prepare('SELECT id, login_hash FROM starter_users ORDER BY id').all()
    assert.equal(users.find((u) => u.id === 'usr-1').login_hash, 'local:usr-1')
    assert.equal(users.find((u) => u.id === 'usr-del').login_hash, 'deleted:usr-del')
    assert.ok(users.find((u) => u.login_hash === 'starter-local-preview-user'))

    // Runtime config secret classifier helper check.
    assert.equal(isSensitiveRuntimeConfigRow({ key: 'BRAND_NAME', encrypted: 0 }), false)
    assert.equal(isSensitiveRuntimeConfigRow({ key: 'BRAND_NAME', encrypted: 1 }), true)
    assert.equal(isSensitiveRuntimeConfigRow({ key: 'STRIPE_SECRET_KEY', encrypted: 0 }), true)
    assert.equal(isSensitiveRuntimeConfigRow({ key: 'OPS_NOTIFY_FEISHU_WEBHOOK_URL', encrypted: 0 }), true)

    localDb.close()
  } finally {
    remoteDb.close()
    rmSync(workDir, { recursive: true, force: true })
  }
})

test('atomicSwapShard rolls back cleanly on post-swap failure and recovers interrupted swap journals', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'a7s-db-swap-test-'))
  try {
    const persistRoot = join(workDir, '.cloudflare', 'state')
    const objDir = join(persistRoot, 'v3', 'd1', 'miniflare-D1DatabaseObject')
    const stagingDir = join(persistRoot, 'v3', 'd1', '.staging')
    mkdirSync(objDir, { recursive: true })
    mkdirSync(stagingDir, { recursive: true })

    const shardName = 'feedfacefeedfacefeedfacefeedfacefeedfacefeedfacefeedfacefeedface.sqlite'
    const targetFile = join(objDir, shardName)
    const stagingFile = join(stagingDir, shardName)

    const oldDb = new DatabaseSync(targetFile)
    oldDb.exec("CREATE TABLE starter_environment(slot INTEGER PRIMARY KEY, origin TEXT, mode TEXT); INSERT INTO starter_environment VALUES (1, 'http://127.0.0.1:5173', 'test'); CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('old-good');")
    oldDb.close()

    const newDb = new DatabaseSync(stagingFile)
    newDb.exec("CREATE TABLE starter_environment(slot INTEGER PRIMARY KEY, origin TEXT, mode TEXT); INSERT INTO starter_environment VALUES (1, 'http://127.0.0.1:5173', 'test'); CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('new-bad');")
    newDb.close()

    // Simulate post-swap verification failure -> automatic rollback to old-good!
    assert.throws(() => {
      atomicSwapShard({
        persistRoot,
        stagingShardPath: stagingFile,
        shardFilename: shardName,
        localDbId: randomUUID(),
        cf: () => [{ success: true, results: { rows: [['http://127.0.0.1:5173', 'test']] } }],
        localOrigin: 'http://127.0.0.1:5173',
        expectedEnvCheck: true,
        postSwapVerify() {
          throw new Error('Simulated readback failure')
        },
        runId: 'rb1',
      })
    }, /Simulated readback failure/)

    const checkOld = new DatabaseSync(targetFile, { readOnly: true })
    assert.equal(checkOld.prepare('SELECT v FROM marker').get().v, 'old-good')
    checkOld.close()
    assert.equal(existsSync(join(objDir, 'swap-journal.json')), false)

    // Simulate crash during swap with corrupted target and valid backup -> recoverInterruptedSwap restores backup.
    const backupFile = `${targetFile}.pull-bak-crash1`
    writeFileSync(backupFile, readFileSync(targetFile))
    writeFileSync(targetFile, 'corrupted-partial-bytes')
    writeFileSync(join(objDir, 'swap-journal.json'), JSON.stringify({
      runId: 'crash1',
      phase: 'swapping',
      targetFile,
      backupFile,
      tmpTarget: `${targetFile}.incoming-crash1`,
    }))

    const rec = recoverInterruptedSwap(persistRoot, { localOrigin: 'http://127.0.0.1:5173' })
    assert.equal(rec.recovered, true)
    assert.equal(rec.action, 'restored-backup')
    const afterRec = new DatabaseSync(targetFile, { readOnly: true })
    assert.equal(afterRec.prepare('SELECT v FROM marker').get().v, 'old-good')
    afterRec.close()

    // Windows path & transient EBUSY retry verification.
    assert.equal(resolvePersistRoot('C:\\repo\\app', undefined), process.platform === 'win32' ? win32.resolve('C:\\repo\\app', '.cloudflare\\state') : resolvePersistRoot('C:\\repo\\app', undefined))
    let attempts = 0
    const retryOut = withFsRetry(() => {
      attempts += 1
      if (attempts < 3) {
        const err = new Error('busy')
        err.code = 'EBUSY'
        throw err
      }
      return 'ok'
    }, { attempts: 5, delayMs: 1 })
    assert.equal(retryOut, 'ok')
    assert.equal(attempts, 3)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
})

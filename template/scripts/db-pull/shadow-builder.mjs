import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { environmentColumnForTable, MIGRATION_LEDGER_TABLES, verifyRedactedDatabase } from './redactor.mjs'
import { querySingleStatement } from './source-d1.mjs'
import { quoteIdentifier } from './sql-lexer.mjs'

const SHARD_OBJECT_SUBDIR = join('v3', 'd1', 'miniflare-D1DatabaseObject')
const D1_DIR_SUBDIR = join('v3', 'd1')
const JOURNAL_NAME = 'swap-journal.json'
const RETRYABLE_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Retries transient Windows file-lock errors (`EPERM` / `EBUSY` / `EACCES`) with fixed backoff.
 */
export function withFsRetry(fn, { attempts = 5, delayMs = 300 } = {}) {
  let lastError
  for (let i = 0; i < attempts; i++) {
    try {
      return fn()
    } catch (error) {
      lastError = error
      if (!RETRYABLE_FS_CODES.has(error?.code) || i === attempts - 1) throw error
      sleepSync(delayMs)
    }
  }
  throw lastError
}

function fsyncFile(filePath) {
  const fd = openSync(filePath, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function fsyncDirBestEffort(dirPath) {
  try {
    const fd = openSync(dirPath, 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch {
    // Directory fsync is unsupported on Windows; ignore cleanly.
  }
}

function removeIfExists(filePath) {
  if (!existsSync(filePath)) return
  withFsRetry(() => unlinkSync(filePath))
}

function moveIfExists(fromPath, toPath) {
  if (!existsSync(fromPath)) return false
  withFsRetry(() => renameSync(fromPath, toPath))
  return true
}

function writeJournal(journalPath, payload) {
  const temp = `${journalPath}.tmp`
  writeFileSync(temp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
  fsyncFile(temp)
  withFsRetry(() => renameSync(temp, journalPath))
  fsyncDirBestEffort(dirname(journalPath))
}

export function resolvePersistRoot(cwd, persistTo) {
  return resolve(cwd, persistTo ?? join('.cloudflare', 'state'))
}

/**
 * Discovers the deterministic miniflare SQLite shard filename for `localDbId` by probing
 * a clean temporary persist directory using `cf d1 raw <localDbId> --local --sql "SELECT 1"`.
 */
export function discoverLocalShardFilename(cf, localDbId, stagingPersistRoot) {
  mkdirSync(stagingPersistRoot, { recursive: true, mode: 0o700 })
  querySingleStatement(cf, localDbId, 'SELECT 1', [], { local: true, persistTo: stagingPersistRoot })
  const objectDir = join(stagingPersistRoot, SHARD_OBJECT_SUBDIR)
  if (!existsSync(objectDir)) {
    throw new Error('Could not locate miniflare-D1DatabaseObject directory after local D1 probe.')
  }
  const shards = readdirSync(objectDir)
    .filter((name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite')
  if (shards.length !== 1) {
    throw new Error(`Expected exactly 1 probed D1 shard file, found ${shards.length}.`)
  }
  return shards[0]
}

/**
 * Verifies that no local dev server (`cf dev` / `workerd`) holds an exclusive lock on the target shard.
 */
export function assertShardUnlocked(targetFile) {
  if (!existsSync(targetFile)) return
  let db
  try {
    db = new DatabaseSync(targetFile)
    db.exec('PRAGMA busy_timeout = 0;')
    db.exec('BEGIN EXCLUSIVE;')
    db.exec('ROLLBACK;')
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (/locked|busy|SQLITE_BUSY/i.test(msg)) {
      throw new Error(
        `Target local D1 shard is locked by another process. Stop pnpm dev / cf dev and retry: ${targetFile}`,
      )
    }
    throw error
  } finally {
    try {
      db?.close()
    } catch {
      // Ignore close errors after failed lock probe.
    }
  }
}

function checkpointAndClose(filePath) {
  const db = new DatabaseSync(filePath)
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
  } finally {
    db.close()
  }
}

function restoreBackupSet(targetFile, backupFile) {
  removeIfExists(`${targetFile}-wal`)
  removeIfExists(`${targetFile}-shm`)
  removeIfExists(targetFile)
  moveIfExists(`${backupFile}-wal`, `${targetFile}-wal`)
  moveIfExists(`${backupFile}-shm`, `${targetFile}-shm`)
  if (existsSync(backupFile)) {
    withFsRetry(() => renameSync(backupFile, targetFile))
  }
  fsyncDirBestEffort(dirname(targetFile))
}

function cleanupBackupSet(backupFile) {
  removeIfExists(backupFile)
  removeIfExists(`${backupFile}-wal`)
  removeIfExists(`${backupFile}-shm`)
}

/**
 * Recovers an interrupted swap left behind by a prior crash (`SIGKILL` / power loss).
 */
export function recoverInterruptedSwap(persistRoot, { localOrigin, keepEnvironment = false } = {}) {
  const objectDir = join(persistRoot, SHARD_OBJECT_SUBDIR)
  const journalPath = join(objectDir, JOURNAL_NAME)
  if (!existsSync(journalPath)) return { recovered: false, action: 'none' }

  const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
  const { targetFile, backupFile, tmpTarget, runId } = journal
  let targetHealthy = false
  if (targetFile && existsSync(targetFile)) {
    let db
    try {
      db = new DatabaseSync(targetFile, { readOnly: true })
      const quick = db.prepare('PRAGMA quick_check').get()
      const quickVal = quick ? String(Object.values(quick)[0]) : ''
      if (quickVal === 'ok') {
        const hasEnv = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='starter_environment'").get()
        if (!hasEnv) {
          targetHealthy = true
        } else {
          const envRow = db.prepare('SELECT origin, mode FROM starter_environment WHERE slot = 1').get()
          targetHealthy = Boolean(
            envRow &&
            (!localOrigin || envRow.origin === localOrigin) &&
            (keepEnvironment || envRow.mode === 'test'),
          )
        }
      }
    } catch {
      targetHealthy = false
    } finally {
      try {
        db?.close()
      } catch {
        // Ignore close error on broken shard.
      }
    }
  }

  let action
  if (targetHealthy) {
    if (tmpTarget) removeIfExists(tmpTarget)
    if (backupFile) cleanupBackupSet(backupFile)
    action = 'committed-cleanup'
  } else if (backupFile && existsSync(backupFile)) {
    if (tmpTarget) removeIfExists(tmpTarget)
    restoreBackupSet(targetFile, backupFile)
    action = 'restored-backup'
  } else {
    if (tmpTarget) removeIfExists(tmpTarget)
    action = 'cleared-stale-journal'
  }

  removeIfExists(journalPath)
  fsyncDirBestEffort(objectDir)
  return { recovered: true, action, runId }
}

function insertRows(db, tableName, columns, rows) {
  if (rows.length === 0) return
  const qTable = quoteIdentifier(tableName)
  const colNames = columns.map((c) => c.name)
  const qCols = colNames.map(quoteIdentifier).join(', ')
  const placeholders = colNames.map(() => '?').join(', ')
  const stmt = db.prepare(`INSERT INTO ${qTable} (${qCols}) VALUES (${placeholders})`)
  for (const row of rows) {
    stmt.run(...colNames.map((name) => (row[name] === undefined ? null : row[name])))
  }
}

/**
 * Populates a clean shadow SQLite shard strictly WITHOUT triggers during data load, then
 * restores indexes/views/triggers, rebinds `starter_environment`, verifies SQLite integrity,
 * foreign-key closure, and redaction invariants, checkpoints WAL, and closes cleanly.
 */
export function buildShadowShard({
  shardPath,
  reader,
  redactor,
  localOrigin,
  targetMode = 'test',
  sourceEnv = 'live',
  keepEnvironment = false,
  maxRows = 20_000,
  maxTotalRows = 100_000,
  linkLocalPreviewAccountId = null,
}) {
  const schema = reader.listSchemaObjects()
  const tables = schema.filter((obj) => obj.type === 'table' && obj.sql)
  const indexes = schema.filter((obj) => obj.type === 'index' && obj.sql)
  const views = schema.filter((obj) => obj.type === 'view' && obj.sql)
  const triggers = schema.filter((obj) => obj.type === 'trigger' && obj.sql)

  // Start from a completely empty file so stale objects cannot survive.
  removeIfExists(`${shardPath}-wal`)
  removeIfExists(`${shardPath}-shm`)
  removeIfExists(shardPath)

  const db = new DatabaseSync(shardPath)
  const summary = {
    tablesCreated: 0,
    indexesRestored: 0,
    viewsRestored: 0,
    triggersRestored: 0,
    rowsWritten: 0,
    truncatedTables: [],
    skippedTables: [],
    migrationsCopied: {},
  }

  try {
    db.exec('PRAGMA foreign_keys = OFF;')
    db.exec('BEGIN IMMEDIATE;')

    // Phase 1: create tables only (NO indexes, views, or triggers).
    for (const table of tables) {
      db.exec(table.sql)
      summary.tablesCreated += 1
    }

    // Phase 2: stream + redact + insert data with zero trigger side effects.
    let remainingBudget = maxTotalRows
    for (const table of tables) {
      if (table.name === 'starter_environment') continue
      if (MIGRATION_LEDGER_TABLES.has(table.name)) {
        const applied = reader.listAppliedMigrations(table.name)
        const insertMig = db.prepare(`INSERT INTO ${quoteIdentifier(table.name)} (name) VALUES (?)`)
        for (const name of applied) insertMig.run(name)
        summary.migrationsCopied[table.name] = applied.length
        continue
      }
      if (redactor.isTier0Table(table.name)) {
        summary.skippedTables.push(table.name)
        continue
      }
      if (remainingBudget <= 0) {
        summary.truncatedTables.push(table.name)
        continue
      }

      const columns = reader.listTableColumns(table.name)
      const envCol = environmentColumnForTable(table.name, columns)
      const whereSql = !keepEnvironment && envCol && sourceEnv
        ? `${quoteIdentifier(envCol)} = '${sourceEnv === 'test' ? 'test' : 'live'}'`
        : ''
      const pkColumns = columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name)
      const hasRowid = reader.tableHasRowid(table)
      const limit = Math.min(maxRows, remainingBudget)

      const result = reader.readTableRows(table.name, columns, {
        hasRowid,
        pkColumns,
        whereSql,
        maxRows: limit,
        onPage(pageRows) {
          const transformed = []
          for (const raw of pageRows) {
            const cleaned = redactor.redactRow(table.name, raw, columns)
            if (cleaned !== null) transformed.push(cleaned)
          }
          insertRows(db, table.name, columns, transformed)
          summary.rowsWritten += transformed.length
          remainingBudget -= transformed.length
        },
      })
      if (result.truncated) summary.truncatedTables.push(table.name)
    }

    // Phase 3: rebind starter_environment to the local loopback origin.
    const hasEnvTable = tables.some((t) => t.name === 'starter_environment')
    if (hasEnvTable) {
      db.exec('DELETE FROM starter_environment;')
      db.prepare('INSERT INTO starter_environment(slot, origin, mode) VALUES (1, ?, ?)').run(localOrigin, targetMode)
    }

    // Optional local preview membership link (strictly local, never touches remote).
    if (linkLocalPreviewAccountId) {
      const hasUsers = tables.some((t) => t.name === 'starter_users')
      const hasMembers = tables.some((t) => t.name === 'starter_members')
      const hasAccounts = tables.some((t) => t.name === 'starter_accounts')
      if (hasUsers && hasMembers && hasAccounts) {
        const acct = db.prepare('SELECT id FROM starter_accounts WHERE id = ?').get(linkLocalPreviewAccountId)
        if (!acct) throw new Error(`Cannot link local preview user: account ${linkLocalPreviewAccountId} not found.`)
        const existingLocal = db.prepare("SELECT id FROM starter_users WHERE login_hash = 'starter-local-preview-user'").get()
        const localUserId = existingLocal ? String(existingLocal.id) : 'local-preview-user'
        if (!existingLocal) {
          db.prepare("INSERT OR IGNORE INTO starter_users(id, login_hash, email_verified) VALUES (?, 'starter-local-preview-user', 1)").run(localUserId)
        }
        db.prepare("INSERT OR IGNORE INTO starter_members(account_id, user_id, role) VALUES (?, ?, 'member')").run(linkLocalPreviewAccountId, localUserId)
      }
    }

    // Phase 4: restore indexes, views, and triggers AFTER data load.
    for (const index of indexes) {
      db.exec(index.sql)
      summary.indexesRestored += 1
    }
    for (const view of views) {
      db.exec(view.sql)
      summary.viewsRestored += 1
    }
    for (const trigger of triggers) {
      db.exec(trigger.sql)
      summary.triggersRestored += 1
    }

    db.exec('COMMIT;')

    // Phase 5: enforce integrity, FK closure, and redaction invariants before closing.
    db.exec('PRAGMA foreign_keys = ON;')
    const integrity = db.prepare('PRAGMA integrity_check').all()
    if (integrity.length !== 1 || String(Object.values(integrity[0])[0]) !== 'ok') {
      throw new Error(`Shadow database integrity_check failed: ${JSON.stringify(integrity)}`)
    }
    const fkErrors = db.prepare('PRAGMA foreign_key_check').all()
    if (fkErrors.length > 0) {
      throw new Error(`Shadow database foreign_key_check failed with ${fkErrors.length} violation(s).`)
    }
    verifyRedactedDatabase(db, { localOrigin, keepEnvironment })

    db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
  } catch (error) {
    try {
      db.exec('ROLLBACK;')
    } catch {
      // Transaction may not be active.
    }
    throw error
  } finally {
    db.close()
  }

  // Never leave stale WAL/SHM attached to the built shadow shard.
  if (existsSync(`${shardPath}-wal`) || existsSync(`${shardPath}-shm`)) {
    removeIfExists(`${shardPath}-wal`)
    removeIfExists(`${shardPath}-shm`)
  }
  return summary
}

/**
 * Atomically replaces ONLY the single target `<hash>.sqlite` shard inside
 * `<persistRoot>/v3/d1/miniflare-D1DatabaseObject/`, preserving `v3/r2/` and all sibling
 * D1 database shards. Writes `swap-journal.json` for crash recovery and rolls back
 * automatically if post-swap `cf` readback fails.
 */
export function atomicSwapShard({
  persistRoot,
  stagingShardPath,
  shardFilename,
  localDbId,
  cf,
  localOrigin,
  keepEnvironment = false,
  keepBackup = false,
  expectedEnvCheck = true,
  postSwapVerify = null,
  runId = randomBytes(6).toString('hex'),
}) {
  const objectDir = join(persistRoot, SHARD_OBJECT_SUBDIR)
  mkdirSync(objectDir, { recursive: true })
  const targetFile = join(objectDir, shardFilename)
  const backupFile = `${targetFile}.pull-bak-${runId}`
  const tmpTarget = `${targetFile}.incoming-${runId}`
  const journalPath = join(objectDir, JOURNAL_NAME)

  assertShardUnlocked(targetFile)

  // Seed metadata.sqlite only if the local persist dir has never been initialized yet.
  const stagingObjectDir = dirname(stagingShardPath)
  const stagingMetadata = join(stagingObjectDir, 'metadata.sqlite')
  const targetMetadata = join(objectDir, 'metadata.sqlite')
  if (!existsSync(targetMetadata) && existsSync(stagingMetadata)) {
    withFsRetry(() => copyFileSync(stagingMetadata, targetMetadata))
  }

  writeJournal(journalPath, { runId, phase: 'preparing', targetFile, backupFile, tmpTarget })

  // Copy shadow shard into the target directory (same filesystem/volume) and fsync before swap.
  withFsRetry(() => copyFileSync(stagingShardPath, tmpTarget))
  fsyncFile(tmpTarget)

  const hadExisting = existsSync(targetFile)
  if (hadExisting) {
    checkpointAndClose(targetFile)
  }

  try {
    writeJournal(journalPath, { runId, phase: 'backing-up', targetFile, backupFile, tmpTarget })
    if (hadExisting) {
      moveIfExists(`${targetFile}-wal`, `${backupFile}-wal`)
      moveIfExists(`${targetFile}-shm`, `${backupFile}-shm`)
      withFsRetry(() => renameSync(targetFile, backupFile))
    } else {
      // Remove any stray sidecars even when the primary shard did not exist.
      removeIfExists(`${targetFile}-wal`)
      removeIfExists(`${targetFile}-shm`)
    }

    writeJournal(journalPath, { runId, phase: 'swapping', targetFile, backupFile, tmpTarget })
    withFsRetry(() => renameSync(tmpTarget, targetFile))
    fsyncDirBestEffort(objectDir)

    writeJournal(journalPath, { runId, phase: 'verifying', targetFile, backupFile, tmpTarget })
    if (expectedEnvCheck) {
      const envRes = querySingleStatement(
        cf,
        localDbId,
        'SELECT origin, mode FROM starter_environment WHERE slot = 1',
        [],
        { local: true, persistTo: persistRoot },
      )
      const row = envRes.rows[0]
      if (!row || String(row[0]) !== localOrigin || (!keepEnvironment && String(row[1]) !== 'test')) {
        throw new Error(`Post-swap readback mismatch for starter_environment: got ${JSON.stringify(row)}.`)
      }
    }
    if (postSwapVerify) {
      postSwapVerify({ targetFile, persistRoot, cf, localDbId })
    }
  } catch (error) {
    // Immediate rollback to the previous shard (and its checkpointed state).
    removeIfExists(tmpTarget)
    if (hadExisting && existsSync(backupFile)) {
      try {
        restoreBackupSet(targetFile, backupFile)
      } catch (rollbackError) {
        const msg = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
        throw new Error(`Swap failed AND rollback failed (${msg}). Original error: ${error.message}`)
      }
    } else {
      removeIfExists(`${targetFile}-wal`)
      removeIfExists(`${targetFile}-shm`)
      removeIfExists(targetFile)
    }
    removeIfExists(journalPath)
    fsyncDirBestEffort(objectDir)
    throw error
  }

  // Finalize: keep or remove backup and clear journal.
  if (keepBackup) {
    for (const entry of readdirSync(objectDir)) {
      if (entry.startsWith(`${shardFilename}.pull-bak-`) && join(objectDir, entry) !== backupFile) {
        removeIfExists(join(objectDir, entry))
      }
    }
  } else {
    cleanupBackupSet(backupFile)
  }
  removeIfExists(journalPath)
  fsyncDirBestEffort(objectDir)

  return { targetFile, backupFile: keepBackup && hadExisting ? backupFile : null, runId }
}

/**
 * Full end-to-end shadow pull orchestrator with guaranteed staging cleanup.
 */
export function pullRemoteToLocalShadow({
  cwd = process.cwd(),
  persistTo = null,
  cf,
  remoteReader,
  redactor,
  localDbId,
  localOrigin,
  sourceEnv = 'live',
  keepEnvironment = false,
  keepBackup = false,
  maxRows = 20_000,
  maxTotalRows = 100_000,
  linkLocalPreviewAccountId = null,
  postSwapVerify = null,
}) {
  const persistRoot = resolvePersistRoot(cwd, persistTo)
  const recovery = recoverInterruptedSwap(persistRoot, { localOrigin, keepEnvironment })

  const runId = randomBytes(6).toString('hex')
  const d1Parent = join(persistRoot, D1_DIR_SUBDIR)
  mkdirSync(d1Parent, { recursive: true })
  const stagingRoot = join(d1Parent, `.pull-staging-${runId}`)
  mkdirSync(stagingRoot, { recursive: true, mode: 0o700 })
  try {
    chmodSync(stagingRoot, 0o700)
  } catch {
    // chmod is best-effort on Windows.
  }

  try {
    const shardFilename = discoverLocalShardFilename(cf, localDbId, stagingRoot)
    const stagingShardPath = join(stagingRoot, SHARD_OBJECT_SUBDIR, shardFilename)

    const remoteMarker = remoteReader.readEnvironmentMarker()
    const targetMode = keepEnvironment ? (remoteMarker?.mode ?? 'test') : 'test'

    const buildSummary = buildShadowShard({
      shardPath: stagingShardPath,
      reader: remoteReader,
      redactor,
      localOrigin,
      targetMode,
      sourceEnv,
      keepEnvironment,
      maxRows,
      maxTotalRows,
      linkLocalPreviewAccountId,
    })

    const swapSummary = atomicSwapShard({
      persistRoot,
      stagingShardPath,
      shardFilename,
      localDbId,
      cf,
      localOrigin,
      keepEnvironment,
      keepBackup,
      postSwapVerify,
      runId,
    })

    return {
      recovery,
      persistRoot,
      shardFilename,
      targetFile: swapSummary.targetFile,
      backupFile: swapSummary.backupFile,
      buildSummary,
      redactionStats: redactor.getStats(),
    }
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true })
  }
}

import { environmentColumnForTable } from './redactor.mjs'
import { parseQuotedSqlLiteral, quoteIdentifier } from './sql-lexer.mjs'

const DEFAULT_PAGE_SIZE = 100
const MIN_PAGE_SIZE = 1
const MAX_SAFE_ROW_JSON_BYTES = 8 * 1024 * 1024

function isOversizedError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return /enobufs|too large|maxbuffer|response size|payload too large|limit exceeded|7500|10002|memory/i.test(message)
}

/**
 * Validates that every D1 statement parameter passed to `cf@1.0.0` is a string.
 * `cf@1.0.0` rejects JSON numbers inside `--params` / `--batch` with `[10001] Invalid input`.
 */
export function assertStringParams(params) {
  if (!Array.isArray(params)) return []
  return params.map((value) => {
    if (typeof value === 'string') return value
    throw new Error('D1 CLI parameters must be serialized as strings for cf@1.0.0 compatibility.')
  })
}

/**
 * Executes a single read-only SQL statement via the injected `cf` runner.
 * Never batches multiple semicolon-separated statements into `--sql`, because `cf d1 raw --sql`
 * returns only the last result set.
 */
export function querySingleStatement(cf, dbId, sql, params = [], { local = false, persistTo = null } = {}) {
  const stringParams = assertStringParams(params)
  const args = ['d1', 'raw', dbId]
  if (local) args.push('--local')
  if (persistTo) args.push('--persist-to', persistTo)
  args.push('--sql', sql)
  for (const param of stringParams) {
    args.push('--params', param)
  }
  const envelope = cf(args)
  if (!Array.isArray(envelope) || envelope.length === 0 || !envelope[0]?.success || !Array.isArray(envelope[0].results?.rows)) {
    throw new Error('D1 query returned an unexpected response envelope. Check cf permissions and database ID.')
  }
  return {
    columns: Array.isArray(envelope[0].results.columns) ? envelope[0].results.columns.map(String) : [],
    rows: envelope[0].results.rows,
  }
}

/**
 * DIP interface adapter backed by `cf d1 raw <db-id> --profile <p>`.
 * Streams table data with `quote(col)` literals and rowid/PK cursor pagination so values remain
 * type-faithful across `cf@1.0.0` HTTP responses without touching disk.
 */
export function createRemoteD1Reader({
  cf,
  dbId,
  pageSize = DEFAULT_PAGE_SIZE,
  maxBytesPerPage = MAX_SAFE_ROW_JSON_BYTES,
  onWarning = null,
}) {
  if (!cf || typeof cf !== 'function') throw new Error('A cf CLI runner function is required.')
  if (typeof dbId !== 'string' || !dbId.trim()) throw new Error('A remote D1 database UUID is required.')
  const initialPageSize = Math.max(MIN_PAGE_SIZE, Math.min(500, Math.floor(pageSize)))

  function query(sql, params = []) {
    return querySingleStatement(cf, dbId, sql, params)
  }

  function listSchemaObjects() {
    const res = query(
      "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type, name",
    )
    return res.rows.map((row) => ({
      type: String(row[0]),
      name: String(row[1]),
      tblName: String(row[2]),
      sql: row[3] === null || row[3] === undefined ? null : String(row[3]),
    }))
  }

  function listTableColumns(tableName) {
    const res = query(`PRAGMA table_info(${quoteIdentifier(tableName)})`)
    return res.rows.map((row) => ({
      cid: Number(row[0]),
      name: String(row[1]),
      type: String(row[2] ?? ''),
      notnull: Number(row[3]) === 1,
      dfltValue: row[4] === null || row[4] === undefined ? null : String(row[4]),
      pk: Number(row[5]),
    }))
  }

  function tableHasRowid(tableMeta) {
    if (!tableMeta?.sql) return true
    return !/\bWITHOUT\s+ROWID\b/i.test(tableMeta.sql)
  }

  function countRows(tableName, whereSql = '') {
    const clause = whereSql ? ` WHERE ${whereSql}` : ''
    const res = query(`SELECT COUNT(*) FROM ${quoteIdentifier(tableName)}${clause}`)
    return Number(res.rows[0]?.[0] ?? 0)
  }

  function readEnvironmentMarker() {
    const tables = query("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('starter_environment', 'starter_owner_environment')")
      .rows.flat()
      .map(String)
    if (tables.includes('starter_owner_environment')) {
      throw new Error('Refusing to pull an owner-mode D1 database into a Commerce local database.')
    }
    if (!tables.includes('starter_environment')) {
      return null
    }
    const marker = query('SELECT origin, mode FROM starter_environment WHERE slot = 1').rows[0]
    if (!marker) return null
    return { origin: String(marker[0]), mode: String(marker[1]) }
  }

  function listAppliedMigrations(ledgerTable) {
    const res = query(`SELECT name FROM ${quoteIdentifier(ledgerTable)} ORDER BY id ASC`)
    return res.rows.map((row) => String(row[0]))
  }

  function readTableRows(tableName, columns, {
    hasRowid = true,
    pkColumns = [],
    whereSql = '',
    maxRows = 20_000,
    onPage = null,
  } = {}) {
    if (!Array.isArray(columns) || columns.length === 0) return { fetched: 0, truncated: false }
    const colNames = columns.map((col) => col.name)
    const selectList = colNames.map((name, idx) => `quote(${quoteIdentifier(name)}) AS c${idx}`).join(', ')
    const qTable = quoteIdentifier(tableName)
    let currentLimit = initialPageSize
    let fetched = 0
    let truncated = false

    const deliver = (rawRows, stripTrailing) => {
      const converted = rawRows.map((row) => {
        const record = {}
        const end = stripTrailing ? row.length - 1 : row.length
        for (let i = 0; i < colNames.length && i < end; i++) {
          record[colNames[i]] = parseQuotedSqlLiteral(row[i])
        }
        return record
      })
      fetched += converted.length
      if (onPage) onPage(converted)
      return converted
    }

    if (hasRowid) {
      let lastRowid = null
      for (;;) {
        const remaining = maxRows - fetched
        if (remaining <= 0) {
          truncated = true
          break
        }
        const limit = Math.min(currentLimit, remaining)
        const predicates = []
        if (whereSql) predicates.push(`(${whereSql})`)
        if (lastRowid !== null) predicates.push(`rowid > ${lastRowid}`)
        const whereClause = predicates.length ? ` WHERE ${predicates.join(' AND ')}` : ''
        const sql = `SELECT ${selectList}, rowid AS __rid FROM ${qTable}${whereClause} ORDER BY rowid ASC LIMIT ${limit}`

        let page
        try {
          page = query(sql)
          if (JSON.stringify(page.rows).length > maxBytesPerPage && limit > MIN_PAGE_SIZE) {
            currentLimit = Math.max(MIN_PAGE_SIZE, Math.floor(limit / 2))
            onWarning?.(`Reducing page size for ${tableName} to ${currentLimit} due to large response payload.`)
            continue
          }
        } catch (error) {
          if (limit > MIN_PAGE_SIZE && isOversizedError(error)) {
            currentLimit = Math.max(MIN_PAGE_SIZE, Math.floor(limit / 2))
            onWarning?.(`Reducing page size for ${tableName} to ${currentLimit} after oversized D1 response.`)
            continue
          }
          throw error
        }

        if (page.rows.length === 0) break
        const nextRowidRaw = page.rows[page.rows.length - 1][colNames.length]
        const nextRowid = Number(nextRowidRaw)
        if (!Number.isSafeInteger(nextRowid) && !/^-?\d+$/.test(String(nextRowidRaw))) {
          throw new Error(`Invalid rowid cursor returned while reading ${tableName}.`)
        }
        lastRowid = String(nextRowidRaw)
        deliver(page.rows, true)
        if (page.rows.length < limit) break
      }
      return { fetched, truncated }
    }

    // WITHOUT ROWID fallback: deterministic primary-key ordering with OFFSET pagination.
    const orderCols = pkColumns.length ? pkColumns : [colNames[0]]
    const orderBy = orderCols.map((col) => `${quoteIdentifier(col)} ASC`).join(', ')
    const whereClause = whereSql ? ` WHERE (${whereSql})` : ''
    let offset = 0
    for (;;) {
      const remaining = maxRows - fetched
      if (remaining <= 0) {
        truncated = true
        break
      }
      const limit = Math.min(currentLimit, remaining)
      const sql = `SELECT ${selectList} FROM ${qTable}${whereClause} ORDER BY ${orderBy} LIMIT ${limit} OFFSET ${offset}`
      let page
      try {
        page = query(sql)
        if (JSON.stringify(page.rows).length > maxBytesPerPage && limit > MIN_PAGE_SIZE) {
          currentLimit = Math.max(MIN_PAGE_SIZE, Math.floor(limit / 2))
          onWarning?.(`Reducing page size for ${tableName} to ${currentLimit} due to large response payload.`)
          continue
        }
      } catch (error) {
        if (limit > MIN_PAGE_SIZE && isOversizedError(error)) {
          currentLimit = Math.max(MIN_PAGE_SIZE, Math.floor(limit / 2))
          onWarning?.(`Reducing page size for ${tableName} to ${currentLimit} after oversized D1 response.`)
          continue
        }
        throw error
      }
      if (page.rows.length === 0) break
      offset += page.rows.length
      deliver(page.rows, false)
      if (page.rows.length < limit) break
    }
    return { fetched, truncated }
  }

  return {
    dbId,
    query,
    listSchemaObjects,
    listTableColumns,
    tableHasRowid,
    countRows,
    readEnvironmentMarker,
    listAppliedMigrations,
    readTableRows,
  }
}

/**
 * Builds a dry-run preview plan without writing anything to disk.
 */
export function buildPullPlan(reader, {
  isTier0Table,
  sourceEnv = 'live',
  maxRows = 20_000,
  localOrigin,
  keepEnvironment = false,
}) {
  const schema = reader.listSchemaObjects()
  const marker = reader.readEnvironmentMarker()
  const tables = schema.filter((obj) => obj.type === 'table')
  const planRows = []

  for (const table of tables) {
    if (isTier0Table(table.name)) {
      planRows.push({
        table: table.name,
        tier: 'L0-empty',
        action: 'skip-rows',
        remoteRows: 0,
        plannedRows: 0,
      })
      continue
    }
    const cols = reader.listTableColumns(table.name)
    const envCol = environmentColumnForTable(table.name, cols)
    const filterSql = !keepEnvironment && envCol && sourceEnv ? `${quoteIdentifier(envCol)} = '${sourceEnv === 'test' ? 'test' : 'live'}'` : ''
    const total = reader.countRows(table.name, filterSql)
    planRows.push({
      table: table.name,
      tier: table.name.startsWith('starter_') ? 'L1-L4-redacted' : 'L5-sniffed',
      action: total > maxRows ? 'truncate-and-redact' : 'pull-and-redact',
      remoteRows: total,
      plannedRows: Math.min(total, maxRows),
    })
  }

  return {
    remoteDbId: reader.dbId,
    remoteMarker: marker,
    localOrigin,
    targetMode: keepEnvironment ? marker?.mode ?? 'test' : 'test',
    sourceEnv: keepEnvironment ? 'all' : sourceEnv,
    tables: planRows,
    totalPlannedRows: planRows.reduce((sum, row) => sum + row.plannedRows, 0),
    skippedTables: planRows.filter((row) => row.action === 'skip-rows').map((row) => row.table),
  }
}

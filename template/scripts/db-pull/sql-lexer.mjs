const TRANSITIONS = {
  INVALID: { semi: 'START', ws: 'INVALID', other: 'NORMAL', explain: 'EXPLAIN', create: 'CREATE', temp: 'NORMAL', trigger: 'NORMAL', end: 'NORMAL' },
  START: { semi: 'START', ws: 'START', other: 'NORMAL', explain: 'EXPLAIN', create: 'CREATE', temp: 'NORMAL', trigger: 'NORMAL', end: 'NORMAL' },
  NORMAL: { semi: 'START', ws: 'NORMAL', other: 'NORMAL', explain: 'NORMAL', create: 'NORMAL', temp: 'NORMAL', trigger: 'NORMAL', end: 'NORMAL' },
  EXPLAIN: { semi: 'START', ws: 'EXPLAIN', other: 'NORMAL', explain: 'EXPLAIN', create: 'CREATE', temp: 'NORMAL', trigger: 'NORMAL', end: 'NORMAL' },
  CREATE: { semi: 'START', ws: 'CREATE', other: 'NORMAL', explain: 'NORMAL', create: 'NORMAL', temp: 'CREATE', trigger: 'TRIGGER', end: 'NORMAL' },
  TRIGGER: { semi: 'SEMI', ws: 'TRIGGER', other: 'TRIGGER', explain: 'TRIGGER', create: 'TRIGGER', temp: 'TRIGGER', trigger: 'TRIGGER', end: 'TRIGGER' },
  SEMI: { semi: 'SEMI', ws: 'SEMI', other: 'TRIGGER', explain: 'TRIGGER', create: 'TRIGGER', temp: 'TRIGGER', trigger: 'TRIGGER', end: 'END' },
  END: { semi: 'START', ws: 'END', other: 'TRIGGER', explain: 'TRIGGER', create: 'TRIGGER', temp: 'TRIGGER', trigger: 'TRIGGER', end: 'TRIGGER' },
}

const TX_WRAPPER_RE = /^(?:BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?|COMMIT(?:\s+TRANSACTION)?|ROLLBACK(?:\s+TRANSACTION)?|END(?:\s+TRANSACTION)?)$/i

function isWordChar(ch) {
  return ch !== undefined && (/[A-Za-z0-9_$]/.test(ch) || ch.charCodeAt(0) >= 0x80)
}

function scanToken(src, start) {
  const length = src.length
  let i = start
  for (;;) {
    if (i >= length) return null
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
      i += 1
      continue
    }
    if (ch === '-' && src[i + 1] === '-') {
      i += 2
      while (i < length && src[i] !== '\n' && src[i] !== '\r') i += 1
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2)
      if (close === -1) throw new Error('SQL lexical error: unterminated /* comment.')
      i = close + 2
      continue
    }
    break
  }
  if (i >= length) return null
  const ch = src[i]
  if (ch === ';') return { type: 'semi', start: i, end: i + 1 }
  if (ch === "'" || ch === '"' || ch === '`') {
    let j = i + 1
    while (j < length) {
      if (src[j] === ch) {
        if (src[j + 1] === ch) {
          j += 2
          continue
        }
        return { type: 'other', start: i, end: j + 1 }
      }
      j += 1
    }
    throw new Error('SQL lexical error: unterminated quoted literal or identifier.')
  }
  if (ch === '[') {
    const close = src.indexOf(']', i + 1)
    if (close === -1) throw new Error('SQL lexical error: unterminated bracket identifier.')
    return { type: 'other', start: i, end: close + 1 }
  }
  if (isWordChar(ch)) {
    let j = i + 1
    while (j < length && isWordChar(src[j])) j += 1
    const word = src.slice(i, j).toLowerCase()
    const type = word === 'explain'
      ? 'explain'
      : word === 'create'
        ? 'create'
        : word === 'temp' || word === 'temporary'
          ? 'temp'
          : word === 'trigger'
            ? 'trigger'
            : word === 'end'
              ? 'end'
              : 'other'
    return { type, start: i, end: j }
  }
  return { type: 'other', start: i, end: i + 1 }
}

function stripCommentsForClassifier(statement) {
  return statement
    .replace(/--[^\r\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim()
}

/**
 * Splits SQLite DDL/DML scripts into individual executable statements without misinterpreting
 * semicolons or keywords (such as "BEGIN TRANSACTION") inside comments, string literals, or
 * CREATE TRIGGER ... BEGIN ... END blocks.
 */
export function splitSqlStatements(rawSql, { stripTransactionWrappers = true } = {}) {
  const src = rawSql.charCodeAt(0) === 0xfeff ? rawSql.slice(1) : rawSql
  const out = []
  let state = 'INVALID'
  let stmtStart = 0
  let cursor = 0

  const push = (endPos) => {
    const text = src.slice(stmtStart, endPos).trim()
    const cleaned = stripCommentsForClassifier(text)
    if (!cleaned) return
    if (stripTransactionWrappers && TX_WRAPPER_RE.test(cleaned)) return
    out.push(text)
  }

  for (;;) {
    const tok = scanToken(src, cursor)
    if (!tok) {
      const tail = src.slice(stmtStart)
      if (stripCommentsForClassifier(tail)) {
        if (state !== 'START' && state !== 'NORMAL') {
          throw new Error('SQL lexical error: incomplete statement at EOF (missing semicolon or trigger END).')
        }
        push(src.length)
      }
      return out
    }
    cursor = tok.end
    const next = TRANSITIONS[state][tok.type]
    if (tok.type === 'semi' && (state === 'NORMAL' || state === 'END' || state === 'START')) {
      if (state === 'NORMAL' || state === 'END') push(tok.start)
      stmtStart = tok.end
    }
    state = next
  }
}

/**
 * Safely quotes a SQLite identifier with double quotes.
 */
export function quoteIdentifier(name) {
  if (typeof name !== 'string' || !name.length || name.includes('\0')) {
    throw new Error('Invalid SQLite identifier.')
  }
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * Parses a single value produced by SQLite's `quote(col)` function back into a typed JS value
 * without losing precision, BLOB bytes, or embedded quote characters.
 */
export function parseQuotedSqlLiteral(raw) {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number' || typeof raw === 'bigint' || raw instanceof Uint8Array) return raw
  if (typeof raw !== 'string') return String(raw)
  const trimmed = raw.trim()
  if (trimmed === 'NULL') return null
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replaceAll("''", "'")
  }
  if ((trimmed.startsWith("X'") || trimmed.startsWith("x'")) && trimmed.endsWith("'") && trimmed.length >= 3) {
    const hex = trimmed.slice(2, -1)
    if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
      throw new Error('Invalid SQLite BLOB literal returned by quote().')
    }
    return Uint8Array.from(Buffer.from(hex, 'hex'))
  }
  if (/^-?\d+$/.test(trimmed)) {
    const asBig = BigInt(trimmed)
    const asNum = Number(trimmed)
    if (Number.isSafeInteger(asNum) && BigInt(asNum) === asBig) return asNum
    return asBig
  }
  if (/^-?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$|^-?\d+[eE][+-]?\d+$/.test(trimmed)) {
    return Number(trimmed)
  }
  return raw
}

/**
 * Encodes a JS value into a safe SQLite SQL literal suitable for offline `node:sqlite` writes.
 */
export function formatSqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Cannot encode non-finite number as SQL literal.')
    return String(value)
  }
  if (value instanceof Uint8Array) {
    return `X'${Buffer.from(value).toString('hex').toUpperCase()}'`
  }
  return `'${String(value).replaceAll("'", "''")}'`
}

export interface WaitlistD1Statement {
  bind(...params: (string | number | null)[]): WaitlistD1Statement
  first<T>(): Promise<T | null>
  all?<T>(): Promise<{ results: T[] }>
  run(): Promise<{ meta?: { changes?: number } }>
}

export interface WaitlistD1 {
  prepare(sql: string): WaitlistD1Statement
}

export interface WaitlistEntry {
  email: string
  emailHash: string
  source: string
  locale: string
  createdAt: number
}

export interface WaitlistListOptions {
  search?: string
  source?: string
  locale?: string
  page?: number
  pageSize?: number
  maskEmail?: boolean
}

export interface WaitlistListResult {
  items: WaitlistEntry[]
  total: number
  page: number
  pageSize: number
}

export interface WaitlistSourceStat {
  source: string
  count: number
}

export interface WaitlistStoreResult {
  status: 'subscribed' | 'already_subscribed'
}

export interface WaitlistStore {
  subscribe(entry: WaitlistEntry): Promise<WaitlistStoreResult>
  has(emailHash: string): Promise<boolean>
  count(): Promise<number>
  list?(options?: WaitlistListOptions): Promise<WaitlistListResult>
  sourceStats?(): Promise<WaitlistSourceStat[]>
}

export function maskWaitlistEmail(email: string): string {
  const at = email.indexOf('@')
  if (at <= 0) return '***'
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  const head = local.slice(0, Math.min(2, local.length))
  return `${head}***@${domain}`
}

/**
 * Prevents spreadsheet CSV formula injection (CWE-1236) and formats per RFC 4180.
 */
export function sanitizeCsvCell(raw: string | number | null | undefined): string {
  const text = raw === null || raw === undefined ? '' : String(raw)
  const neutralized = /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replaceAll('"', '""')}"`
  }
  return neutralized
}

export function formatWaitlistCsv(entries: readonly WaitlistEntry[], options: { maskEmail?: boolean } = {}): string {
  const header = ['email', 'email_hash', 'source', 'locale', 'created_at'].join(',')
  const rows = entries.map(entry =>
    [
      sanitizeCsvCell(options.maskEmail ? maskWaitlistEmail(entry.email) : entry.email),
      sanitizeCsvCell(entry.emailHash),
      sanitizeCsvCell(entry.source),
      sanitizeCsvCell(entry.locale),
      sanitizeCsvCell(new Date(entry.createdAt).toISOString()),
    ].join(','),
  )
  return `${[header, ...rows].join('\r\n')}\r\n`
}

export class MemoryWaitlistStore implements WaitlistStore {
  private readonly records = new Map<string, WaitlistEntry>()

  async subscribe(entry: WaitlistEntry): Promise<WaitlistStoreResult> {
    if (this.records.has(entry.emailHash)) {
      return { status: 'already_subscribed' }
    }
    this.records.set(entry.emailHash, entry)
    return { status: 'subscribed' }
  }

  async has(emailHash: string): Promise<boolean> {
    return this.records.has(emailHash)
  }

  async count(): Promise<number> {
    return this.records.size
  }

  async list(options: WaitlistListOptions = {}): Promise<WaitlistListResult> {
    const page = Math.max(1, options.page ?? 1)
    const pageSize = Math.min(200, Math.max(1, options.pageSize ?? 25))
    const q = options.search?.trim().toLowerCase() ?? ''
    const filtered = [...this.records.values()]
      .filter(entry => {
        if (options.source && entry.source !== options.source) return false
        if (options.locale && entry.locale !== options.locale) return false
        if (q && !entry.email.toLowerCase().includes(q) && !entry.source.toLowerCase().includes(q)) return false
        return true
      })
      .sort((a, b) => b.createdAt - a.createdAt)
    const slice = filtered.slice((page - 1) * pageSize, page * pageSize)
    return {
      items: options.maskEmail ? slice.map(e => ({ ...e, email: maskWaitlistEmail(e.email) })) : slice,
      total: filtered.length,
      page,
      pageSize,
    }
  }

  async sourceStats(): Promise<WaitlistSourceStat[]> {
    const counts = new Map<string, number>()
    for (const entry of this.records.values()) {
      counts.set(entry.source, (counts.get(entry.source) ?? 0) + 1)
    }
    return [...counts.entries()]
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source))
  }

  clear() {
    this.records.clear()
  }
}

export class D1WaitlistStore implements WaitlistStore {
  private readonly db: WaitlistD1

  constructor(db: WaitlistD1) {
    this.db = db
  }

  async subscribe(entry: WaitlistEntry): Promise<WaitlistStoreResult> {
    const result = await this.db
      .prepare(
        `INSERT INTO starter_marketing_waitlist (email_hash, email, source, locale, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(email_hash) DO NOTHING`,
      )
      .bind(entry.emailHash, entry.email, entry.source, entry.locale, entry.createdAt)
      .run()
    return { status: result.meta?.changes === 1 ? 'subscribed' : 'already_subscribed' }
  }

  async has(emailHash: string): Promise<boolean> {
    const row = await this.db
      .prepare('SELECT 1 AS found FROM starter_marketing_waitlist WHERE email_hash = ? LIMIT 1')
      .bind(emailHash)
      .first<{ found: number }>()
    return Boolean(row)
  }

  async count(): Promise<number> {
    const row = await this.db
      .prepare('SELECT COUNT(*) AS total FROM starter_marketing_waitlist')
      .bind()
      .first<{ total: number }>()
    return Number(row?.total ?? 0)
  }

  async list(options: WaitlistListOptions = {}): Promise<WaitlistListResult> {
    const page = Math.max(1, options.page ?? 1)
    const pageSize = Math.min(200, Math.max(1, options.pageSize ?? 25))
    const offset = (page - 1) * pageSize

    const conditions: string[] = []
    const params: (string | number | null)[] = []
    if (options.source?.trim()) {
      conditions.push('source = ?')
      params.push(options.source.trim())
    }
    if (options.locale?.trim()) {
      conditions.push('locale = ?')
      params.push(options.locale.trim())
    }
    if (options.search?.trim()) {
      const like = `%${options.search.trim().slice(0, 120)}%`
      conditions.push('(email LIKE ? OR source LIKE ? OR email_hash LIKE ?)')
      params.push(like, like, like)
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

    const countRow = await this.db
      .prepare(`SELECT COUNT(*) AS total FROM starter_marketing_waitlist ${where}`)
      .bind(...params)
      .first<{ total: number }>()

    const stmt = this.db
      .prepare(
        `SELECT email, email_hash AS emailHash, source, locale, created_at AS createdAt
           FROM starter_marketing_waitlist
           ${where}
          ORDER BY created_at DESC, email_hash ASC
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)

    const rowsRes = stmt.all ? await stmt.all<WaitlistEntry>() : { results: [] as WaitlistEntry[] }
    return {
      items: options.maskEmail
        ? rowsRes.results.map(item => ({ ...item, email: maskWaitlistEmail(item.email) }))
        : rowsRes.results,
      total: Number(countRow?.total ?? 0),
      page,
      pageSize,
    }
  }

  async sourceStats(): Promise<WaitlistSourceStat[]> {
    const stmt = this.db.prepare(
      `SELECT source, COUNT(*) AS count
         FROM starter_marketing_waitlist
        GROUP BY source
        ORDER BY count DESC, source ASC
        LIMIT 50`,
    )
    const res = stmt.all ? await stmt.all<WaitlistSourceStat>() : { results: [] as WaitlistSourceStat[] }
    return res.results.map(r => ({ source: r.source, count: Number(r.count ?? 0) }))
  }
}

export const defaultMemoryWaitlistStore = new MemoryWaitlistStore()

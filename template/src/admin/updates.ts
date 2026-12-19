import { starter } from '../starter-meta.ts'

export interface UpstreamReleaseItem {
  readonly version: string
  readonly date: string
  readonly title: string
  readonly summary: string
  readonly url: string
}

export interface UpdatesCheckResult {
  readonly currentVersion: string
  readonly latestVersion: string
  readonly behindCount: number
  readonly upToDate: boolean
  readonly status: 'ok' | 'unavailable'
  readonly checkedAt: number
  readonly cached: boolean
  readonly upgradeCommand: string
  readonly planCommand: string
  readonly releases: readonly UpstreamReleaseItem[]
}

const DEFAULT_RELEASES_API_URL = 'https://api.github.com/repos/AIPMAndy/FreeStack/releases?per_page=20'
const ALLOWED_API_HOSTS = new Set(['api.github.com'])
const ALLOWED_LINK_HOSTS = new Set(['github.com'])
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/
const CACHE_TTL_MS = 60 * 60 * 1000

let cachedFeed: { fetchedAt: number; releases: UpstreamReleaseItem[] } | null = null

export function resetUpdatesCacheForTest(): void {
  cachedFeed = null
}

export function compareSemver(a: string, b: string): number {
  const ma = SEMVER_RE.exec(a.trim())
  const mb = SEMVER_RE.exec(b.trim())
  if (!ma || !mb) return 0
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(ma[i]) - Number(mb[i])
    if (diff !== 0) return diff
  }
  return 0
}

function sanitizeReleaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== 'https:') return null
    if (!ALLOWED_LINK_HOSTS.has(parsed.hostname.toLowerCase())) return null
    if (!parsed.pathname.startsWith('/AIPMAndy/FreeStack/')) return null
    return parsed.href
  } catch {
    return null
  }
}

function summarizeBody(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\s+/g, ' ').trim().slice(0, 400)
}

/**
 * Parses the GitHub Releases API array (`tag_name`, `name`, `published_at`,
 * `html_url`, `body`) and also tolerates legacy `{ version, releases }` payloads.
 */
export function sanitizeReleaseFeed(raw: unknown): UpstreamReleaseItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { releases?: unknown }).releases)
      ? (raw as { releases: unknown[] }).releases
      : []

  const items: UpstreamReleaseItem[] = []
  for (const entry of list.slice(0, 40)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    if (rec.draft === true || rec.prerelease === true) continue
    const rawVersion = typeof rec.tag_name === 'string'
      ? rec.tag_name.trim()
      : typeof rec.version === 'string'
        ? rec.version.trim()
        : ''
    const versionRaw = rawVersion.replace(/^v/i, '')
    if (!SEMVER_RE.test(versionRaw)) continue
    const url = sanitizeReleaseUrl(rec.html_url) ?? sanitizeReleaseUrl(rec.url) ??
      `https://github.com/AIPMAndy/FreeStack/releases/tag/v${versionRaw}`
    const dateSource = typeof rec.published_at === 'string' ? rec.published_at : rec.date
    const date = typeof dateSource === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateSource) ? dateSource.slice(0, 10) : ''
    const title = typeof rec.name === 'string' && rec.name.trim()
      ? rec.name.trim().slice(0, 140)
      : typeof rec.title === 'string' && rec.title.trim()
        ? rec.title.trim().slice(0, 140)
        : `FreeStack v${versionRaw}`
    const summary = summarizeBody(rec.body) || summarizeBody(rec.summary)
    items.push({ version: versionRaw, date, title, summary, url })
  }
  return items.sort((a, b) => compareSemver(b.version, a.version))
}

/**
 * Cross-platform idempotent dry-run plan command (macOS, Linux, Windows PowerShell
 * and cmd.exe): clones into a fresh temporary directory via mkdtempSync, runs
 * scripts/upgrade.mjs --target <cwd> --plan, propagates exit codes, and cleans up.
 */
export const CROSS_PLATFORM_PLAN_COMMAND =
  'node -e "const{mkdtempSync,rmSync}=require(\'node:fs\'),{tmpdir}=require(\'node:os\'),{join}=require(\'node:path\'),{spawnSync}=require(\'node:child_process\');const d=mkdtempSync(join(tmpdir(),\'a7s-upg-\'));try{if(spawnSync(\'git\',[\'clone\',\'--depth\',\'1\',\'https://github.com/AIPMAndy/FreeStack\',d],{stdio:\'inherit\'}).status!==0)process.exit(1);const r=spawnSync(process.execPath,[join(d,\'scripts/upgrade.mjs\'),\'--target\',process.cwd(),\'--plan\'],{stdio:\'inherit\'});process.exitCode=r.status===null?1:r.status}finally{rmSync(d,{recursive:true,force:true})}"'

/**
 * Privacy-preserving upstream release check against the public GitHub Releases API:
 * sends zero site domain, cookies, or identifying headers; caches successful
 * non-empty results for 1 hour per isolate; and returns status `unavailable` (with
 * upToDate false) whenever GitHub cannot be reached or returns no parseable releases.
 */
export async function checkStarterUpdates(options: {
  currentVersion?: string
  feedUrl?: string
  fetcher?: typeof fetch
  nowMs?: () => number
  forceRefresh?: boolean
} = {}): Promise<UpdatesCheckResult> {
  const currentVersion = (options.currentVersion ?? starter.version).replace(/^v/, '')
  const now = (options.nowMs ?? Date.now)()
  const fetcher = options.fetcher ?? fetch
  const planCommand = CROSS_PLATFORM_PLAN_COMMAND

  if (!options.forceRefresh && cachedFeed && now - cachedFeed.fetchedAt < CACHE_TTL_MS) {
    return buildResult(currentVersion, cachedFeed.releases, cachedFeed.fetchedAt, true, 'ok', planCommand)
  }

  const targetUrl = options.feedUrl ?? DEFAULT_RELEASES_API_URL
  try {
    const parsedUrl = new URL(targetUrl)
    if (parsedUrl.protocol !== 'https:' || !ALLOWED_API_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
      return buildResult(currentVersion, [], now, false, 'unavailable', planCommand)
    }

    const res = await fetcher(parsedUrl.href, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'a7s-builder-updates',
      },
    })
    if (!res.ok) {
      return buildResult(currentVersion, cachedFeed?.releases ?? [], now, false, 'unavailable', planCommand)
    }
    const payload = (await res.json()) as unknown
    const releases = sanitizeReleaseFeed(payload)
    if (releases.length === 0) {
      return buildResult(currentVersion, cachedFeed?.releases ?? [], now, false, 'unavailable', planCommand)
    }
    cachedFeed = { fetchedAt: now, releases }
    return buildResult(currentVersion, releases, now, false, 'ok', planCommand)
  } catch {
    return buildResult(currentVersion, cachedFeed?.releases ?? [], now, false, 'unavailable', planCommand)
  }
}

function buildResult(
  currentVersion: string,
  releases: readonly UpstreamReleaseItem[],
  checkedAt: number,
  cached: boolean,
  status: 'ok' | 'unavailable',
  upgradeCommand: string,
): UpdatesCheckResult {
  const newer = releases.filter(item => compareSemver(item.version, currentVersion) > 0)
  const latestVersion = status === 'ok' && releases[0]?.version ? releases[0].version : currentVersion
  return {
    currentVersion,
    latestVersion,
    behindCount: status === 'ok' ? newer.length : 0,
    upToDate: status === 'ok' && newer.length === 0,
    status,
    checkedAt,
    cached,
    upgradeCommand,
    planCommand: upgradeCommand,
    releases,
  }
}

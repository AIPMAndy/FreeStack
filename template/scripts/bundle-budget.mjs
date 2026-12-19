#!/usr/bin/env node
/**
 * Zero-dependency dual-end bundle budget gate.
 *
 * 1. Server: runs `cf workers check --prebuilt` to measure the bundled Worker gzip
 *    size (plus an independent local `gzipSync` measurement of the built bundle)
 *    and asserts it stays under SERVER_GZIP_BUDGET_BYTES.
 * 2. Client: reads Vite's `.vite/manifest.json`, resolves the public homepage
 *    route's static `imports` closure, sums each chunk's `gzipSync(level: 9)`
 *    size, asserts it stays under CLIENT_HOME_GZIP_BUDGET_BYTES, and verifies no
 *    `/admin`-only route chunk leaks into the public homepage closure.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { resolveCfBin } from './cf-bin.mjs'

export const SERVER_GZIP_BUDGET_BYTES = Number(process.env.BUNDLE_SERVER_GZIP_BUDGET_BYTES) || 1_600_000
export const CLIENT_HOME_GZIP_BUDGET_BYTES = Number(process.env.BUNDLE_CLIENT_GZIP_BUDGET_BYTES) || 320 * 1024

function walkFiles(root, maxDepth = 8, depth = 0, acc = []) {
  if (depth > maxDepth || !existsSync(root)) return acc
  let entries = []
  try {
    entries = readdirSync(root)
  } catch {
    return acc
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git') continue
    const full = join(root, name)
    let stat
    try {
      stat = statSync(full)
    } catch {
      continue
    }
    if (stat.isDirectory()) walkFiles(full, maxDepth, depth + 1, acc)
    else if (stat.isFile()) acc.push(full)
  }
  return acc
}

export function findClientManifest(cwd = process.cwd()) {
  const candidates = [
    join(cwd, 'dist/client/.vite/manifest.json'),
    join(cwd, 'dist/.vite/manifest.json'),
    join(cwd, '.cloudflare/output/v1/workers/default/assets/.vite/manifest.json'),
    join(cwd, '.output/public/.vite/manifest.json'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  const roots = [join(cwd, 'dist'), join(cwd, '.cloudflare/output'), join(cwd, '.output')]
  for (const root of roots) {
    const matches = walkFiles(root).filter(file => file.endsWith(`${sep}.vite${sep}manifest.json`))
    if (matches.length > 0) {
      matches.sort()
      return matches[0]
    }
  }
  return null
}

export function gzipFileBytes(absPath) {
  return gzipSync(readFileSync(absPath), { level: 9 }).byteLength
}

/**
 * Collects the transitive static `imports` closure starting from `startKeys`.
 * Dynamic imports are intentionally excluded from the initial-load budget.
 */
export function collectStaticClosure(manifest, startKeys) {
  const visited = new Set()
  const queue = [...startKeys]
  while (queue.length > 0) {
    const key = queue.shift()
    if (!key || visited.has(key) || !manifest[key]) continue
    visited.add(key)
    const imports = Array.isArray(manifest[key].imports) ? manifest[key].imports : []
    for (const dep of imports) {
      if (!visited.has(dep) && manifest[dep]) queue.push(dep)
    }
  }
  return [...visited].sort()
}

function looksLikeAdminRoute(key) {
  const normalized = key.replaceAll('\\', '/')
  if (/(^|\/)src\/routes\/admin(\/|$)/.test(normalized)) return true
  if (/(^|\/)routes\/admin(\/|$)/.test(normalized)) return true
  if (/^admin(\/|$)/.test(normalized)) return true
  return false
}

export function findAdminRouteKeys(manifest) {
  return Object.keys(manifest).filter(looksLikeAdminRoute).sort()
}

export function findHomeEntryKeys(manifest) {
  const keys = Object.keys(manifest)
  const direct = [
    'index.html',
    '/index.html',
    'src/routes/index.tsx',
    'src/routes/index.ts',
    '/src/routes/index.tsx',
    'src/index.tsx',
  ].filter(key => manifest[key])
  if (direct.length > 0) return direct
  const routeModule = keys.filter(key =>
    /(^|\/)routes\/index\.(tsx|ts|jsx|js)$/.test(key.replaceAll('\\', '/')) && !looksLikeAdminRoute(key),
  )
  if (routeModule.length > 0) return routeModule.sort()
  const htmlEntries = keys.filter(key => key.endsWith('.html') && !looksLikeAdminRoute(key) && manifest[key]?.isEntry)
  if (htmlEntries.length > 0) return htmlEntries.sort()
  return keys.filter(key => manifest[key]?.isEntry && !looksLikeAdminRoute(key)).sort()
}

function resolveChunkFile(manifest, assetsDir, key) {
  const entry = manifest[key]
  if (!entry || typeof entry.file !== 'string') return null
  const abs = resolve(assetsDir, entry.file)
  return existsSync(abs) && statSync(abs).isFile() ? abs : null
}

export function measureClientHomeClosure(cwd = process.cwd()) {
  const manifestPath = findClientManifest(cwd)
  if (!manifestPath) {
    return { ok: false, reason: 'client_manifest_missing', hint: 'Run pnpm build with client manifest enabled first.' }
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const assetsDir = dirname(dirname(manifestPath))
  const homeKeys = findHomeEntryKeys(manifest)
  if (homeKeys.length === 0) {
    return { ok: false, manifestPath, reason: 'home_entry_missing' }
  }
  const closureKeys = collectStaticClosure(manifest, homeKeys)
  const adminKeys = findAdminRouteKeys(manifest)
  const leakedAdminKeys = closureKeys.filter(key => looksLikeAdminRoute(key))
  const chunks = []
  let totalGzip = 0
  for (const key of closureKeys) {
    const filePath = resolveChunkFile(manifest, assetsDir, key)
    if (!filePath) {
      return { ok: false, manifestPath, reason: 'chunk_file_missing', key, expected: manifest[key]?.file }
    }
    const bytes = gzipFileBytes(filePath)
    totalGzip += bytes
    chunks.push({ key, file: manifest[key].file, gzipBytes: bytes })
  }
  // Also ensure no manifest chunk emitted solely from admin route modules appears by path.
  const adminFiles = new Set(
    adminKeys.map(key => manifest[key]?.file).filter(Boolean),
  )
  const leakedAdminFiles = chunks.filter(c => adminFiles.has(c.file))
  return {
    ok: true,
    manifestPath,
    homeKeys,
    closureKeys,
    adminRouteCount: adminKeys.length,
    leakedAdminKeys,
    leakedAdminFiles: leakedAdminFiles.map(c => c.file),
    gzipBytes: totalGzip,
    chunkCount: chunks.length,
    chunks,
  }
}

function findPrebuiltWorkerBundle(cwd) {
  const candidates = [
    join(cwd, '.cloudflare/output/v1/workers/default/bundle/index.js'),
    join(cwd, '.cloudflare/output/v1/workers/default/bundle/worker.js'),
    join(cwd, '.cloudflare/output/v1/workers/default/index.js'),
    join(cwd, 'dist/server/index.js'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  const roots = [join(cwd, '.cloudflare/output'), join(cwd, 'dist')]
  const jsFiles = []
  for (const root of roots) {
    for (const file of walkFiles(root)) {
      const rel = relative(root, file).replaceAll(sep, '/')
      if (file.endsWith('.js') && !rel.includes('/assets/') && !rel.includes('/assets.')) jsFiles.push(file)
    }
  }
  jsFiles.sort((a, b) => statSync(b).size - statSync(a).size)
  return jsFiles[0] ?? null
}

function resolveCfCli(cwd) {
  return resolveCfBin(cwd)?.cli ?? null
}

export function measureServerGzip(cwd = process.cwd(), options = {}) {
  const localBundle = findPrebuiltWorkerBundle(cwd)
  const localGzipBytes = localBundle ? gzipFileBytes(localBundle) : null
  let cfGzipBytes = null

  if (!options.skipCfCheck) {
    const cli = resolveCfCli(cwd)
    if (!cli) {
      return { ok: false, reason: 'cf_cli_missing', localGzipBytes }
    }
    const tempDir = mkdtempSync(join(tmpdir(), 'a7s-bundle-budget-'))
    try {
      const outfile = join(tempDir, 'startup.cpuprofile')
      const env = { ...process.env, CI: 'true', CF_SEND_TELEMETRY: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' }
      for (const key of [
        'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL', 'CLOUDFLARE_ACCOUNT_ID',
        'CF_API_TOKEN', 'CF_ACCOUNT_ID',
      ]) delete env[key]
      const result = spawnSync(process.execPath, [cli, 'workers', 'check', '--prebuilt', '--outfile', outfile, '--profile', 'default'], {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 180_000,
        maxBuffer: 16 * 1024 * 1024,
      })
      if (result.error || result.status !== 0) {
        return {
          ok: false,
          reason: 'cf_workers_check_failed',
          detail: (result.stderr || result.stdout || result.error?.message || '').slice(0, 400),
          localGzipBytes,
        }
      }
      const parsed = JSON.parse(result.stdout)
      const bytes = parsed?.bundle?.gzipSizeBytes ?? parsed?.bundle?.gzipBytes
      if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0) cfGzipBytes = bytes
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }

  const measuredGzip = cfGzipBytes ?? localGzipBytes
  if (measuredGzip === null) return { ok: false, reason: 'server_bundle_missing', localGzipBytes }
  return {
    ok: true,
    cfGzipBytes,
    localGzipBytes,
    gzipBytes: measuredGzip,
    bundleName: localBundle ? basename(localBundle) : 'prebuilt-worker',
  }
}

export function checkBundleBudgets(cwd = process.cwd(), options = {}) {
  const serverBudget = options.serverBudget ?? SERVER_GZIP_BUDGET_BYTES
  const clientBudget = options.clientBudget ?? CLIENT_HOME_GZIP_BUDGET_BYTES
  const server = options.skipServerCheck
    ? { ok: true, gzipBytes: 0, skipped: true }
    : measureServerGzip(cwd, options)
  const client = measureClientHomeClosure(cwd)
  const failures = []

  if (!server.ok) failures.push(`Server prebuilt gzip check failed: ${server.reason}${server.detail ? ` (${server.detail})` : ''}`)
  else if (server.gzipBytes > serverBudget) {
    failures.push(`Server gzip ${server.gzipBytes} B exceeds budget ${serverBudget} B.`)
  }

  if (!client.ok) failures.push(`Client manifest budget check failed: ${client.reason}${client.key ? ` (${client.key})` : ''}`)
  else {
    if (client.gzipBytes > clientBudget) {
      failures.push(`Client homepage static closure gzip ${client.gzipBytes} B exceeds budget ${clientBudget} B.`)
    }
    if (client.leakedAdminKeys.length > 0 || client.leakedAdminFiles.length > 0) {
      failures.push(
        `Public homepage static closure leaks /admin-only chunks: ${[...client.leakedAdminKeys, ...client.leakedAdminFiles].join(', ')}`,
      )
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    budgets: { serverGzipBytes: serverBudget, clientHomeGzipBytes: clientBudget },
    server,
    client,
  }
}

export function assertBundleBudgets(cwd = process.cwd(), options = {}) {
  const report = checkBundleBudgets(cwd, options)
  if (report.server.ok && !report.server.skipped) {
    console.log(`Bundle budget · server gzip: ${report.server.gzipBytes} B (budget ${report.budgets.serverGzipBytes} B)`)
  }
  if (report.client.ok) {
    console.log(
      `Bundle budget · home static closure: ${report.client.gzipBytes} B across ${report.client.chunkCount} chunks ` +
        `(budget ${report.budgets.clientHomeGzipBytes} B; ${report.client.adminRouteCount} admin route chunks isolated)`,
    )
  }
  if (!report.ok) {
    throw new Error(report.failures.join('\n'))
  }
  return report
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2)
  const skipCfCheck = args.includes('--skip-cf-check')
  try {
    assertBundleBudgets(process.cwd(), { skipCfCheck })
    console.log('Bundle budget check passed.')
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

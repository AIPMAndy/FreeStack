#!/usr/bin/env node
/**
 * Zero-dependency multi-site CLI and local stdio MCP bridge for the FreeStack Site Admin Control Plane.
 * Security invariants:
 * - Credentials stored only in 0600 file inside 0700 directory (`~/.freestack/admin-sites.json`).
 * - Keys are accepted strictly from stdin (never CLI flags) and verified live before persistence.
 * - Enforces HTTPS (loopback HTTP allowed only for local dev) and `redirect: 'error'` to prevent Bearer leaks.
 * - Redacts any `fs_adm_*` token before printing diagnostics.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const KEY_PATTERN = /^fs_adm_[A-Za-z0-9_-]{43}$/
const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/
const FORBIDDEN_SLUGS = new Set(['constructor', 'prototype', '__proto__', 'tostring', 'valueof', 'hasownproperty'])
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/
const MCP_PROTOCOL_VERSION = '2025-11-25'
const REQUEST_TIMEOUT_MS = 20_000

export function assertValidSlug(rawSlug) {
  const slug = String(rawSlug ?? '')
  if (!SLUG_PATTERN.test(slug) || FORBIDDEN_SLUGS.has(slug.toLowerCase())) {
    throw new Error('Site slug must match /^[a-z0-9][a-z0-9_-]{0,63}$/ and cannot use a reserved property name.')
  }
  return slug
}

export function redactSecrets(text) {
  return String(text ?? '').replace(/fs_adm_[A-Za-z0-9_-]+/g, 'fs_adm_[REDACTED]')
}

export function defaultStorePath(env = process.env) {
  const override = env.FREESTACK_ADMIN_STORE ?? env.A7S_ADMIN_STORE
  if (typeof override === 'string' && override.trim()) {
    return override.trim()
  }
  return join(homedir(), '.freestack', 'admin-sites.json')
}

export function assertSafeOrigin(rawOrigin) {
  let parsed
  try {
    parsed = new URL(String(rawOrigin ?? '').trim())
  } catch {
    throw new Error('Invalid site URL. Provide an exact https:// origin.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Site URL must not include embedded credentials.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Site URL must not include query parameters or hash fragments.')
  }
  const host = parsed.hostname.toLowerCase()
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('Site URL must use https:// (http:// is allowed only for localhost/127.0.0.1/[::1]).')
  }
  return parsed.origin
}

async function assertNoSymlink(filePath) {
  try {
    const stat = await lstat(filePath)
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to read or write symbolic link: ${filePath}`)
    }
  } catch (error) {
    if (error && error.code === 'ENOENT') return
    throw error
  }
}

export async function readStore(storePath = defaultStorePath()) {
  await assertNoSymlink(storePath)
  const cleanSites = Object.create(null)
  try {
    const raw = await readFile(storePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || typeof parsed.sites !== 'object' || Array.isArray(parsed.sites)) {
      return { version: 1, sites: cleanSites }
    }
    for (const [key, value] of Object.entries(parsed.sites)) {
      if (SLUG_PATTERN.test(key) && !FORBIDDEN_SLUGS.has(key.toLowerCase()) && value && typeof value === 'object') {
        cleanSites[key] = value
      }
    }
    return { version: 1, sites: cleanSites }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { version: 1, sites: cleanSites }
    throw new Error(`Could not read credential store: ${redactSecrets(error?.message ?? error)}`)
  }
}

export async function writeStoreAtomic(store, storePath = defaultStorePath()) {
  const dir = dirname(storePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  try {
    await chmod(dir, 0o700)
  } catch {
    // chmod is best-effort on Windows filesystems.
  }
  await assertNoSymlink(storePath)
  const tmpPath = join(dir, `.admin-sites.${randomBytes(8).toString('hex')}.tmp`)
  const serialized = JSON.stringify({ version: 1, sites: store.sites }, null, 2) + '\n'
  try {
    await writeFile(tmpPath, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    try {
      await chmod(tmpPath, 0o600)
    } catch {
      // Windows fallback.
    }
    await rename(tmpPath, storePath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
}

async function adminHttp(origin, path, key, { method = 'GET', body, headers = {}, fetcher = fetch } = {}) {
  const safeOrigin = assertSafeOrigin(origin)
  const url = new URL(path, safeOrigin)
  if (url.origin !== safeOrigin) {
    throw new Error('Refusing cross-origin request path.')
  }
  const res = await fetcher(url.href, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json, text/event-stream',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return res
}

export async function addSiteFromKey({ slug, origin, rawKey, storePath = defaultStorePath(), fetcher = fetch }) {
  const safeSlug = assertValidSlug(slug)
  const safeOrigin = assertSafeOrigin(origin)
  const key = String(rawKey ?? '').trim()
  if (!KEY_PATTERN.test(key)) {
    throw new Error('Admin Agent key must match fs_adm_<43-char base64url>.')
  }

  // Verify live against /api/owner/agent/operations before persisting.
  const res = await adminHttp(safeOrigin, '/api/owner/agent/operations', key, { method: 'GET', fetcher })
  if (!res.ok) {
    throw new Error(`Credential verification failed (HTTP ${res.status}). Key was NOT saved.`)
  }
  const catalog = await res.json()
  if (catalog?.ok !== true || !Array.isArray(catalog.operations)) {
    throw new Error('Unexpected response from /api/owner/agent/operations. Key was NOT saved.')
  }

  const store = await readStore(storePath)
  store.sites[safeSlug] = {
    origin: safeOrigin,
    key,
    addedAt: new Date().toISOString(),
    actorId: catalog.principal?.actorId ?? null,
    operationCount: catalog.operations.length,
  }
  await writeStoreAtomic(store, storePath)
  return {
    ok: true,
    slug: safeSlug,
    origin: safeOrigin,
    actorId: catalog.principal?.actorId ?? null,
    operationCount: catalog.operations.length,
  }
}

export async function getSiteConfig(slug, storePath = defaultStorePath()) {
  const safeSlug = assertValidSlug(slug)
  const store = await readStore(storePath)
  const site = store.sites[safeSlug]
  if (!site) {
    throw new Error(`Unknown site slug "${safeSlug}". Run "add <slug> <origin>" first.`)
  }
  return { origin: assertSafeOrigin(site.origin), key: site.key }
}

export async function fetchOperations(slug, { storePath = defaultStorePath(), fetcher = fetch } = {}) {
  const site = await getSiteConfig(slug, storePath)
  const res = await adminHttp(site.origin, '/api/owner/agent/operations', site.key, { method: 'GET', fetcher })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(`Failed to fetch operations (HTTP ${res.status}): ${redactSecrets(data.error ?? 'error')}`)
  }
  return data
}

const READ_OPERATION_SUFFIX_RE =
  /(?:^|[._])(?:list|get|detail|summary|stats|health|timeline|overview|history|audit|whoami|sources|read|metrics|status|search|snapshot|catalog)$/i

export function isLikelyReadOperation(operation) {
  const op = String(operation ?? '').trim()
  if (!op) return false
  if (/^(?:analytics|system|health)\./i.test(op) && !/\.(?:update|write|delete|reset|test|set|create|revoke|ban|unban|adjust|refund|resolve|grant|retry|cancel|reply|toggle|export)$/i.test(op)) {
    return true
  }
  return READ_OPERATION_SUFFIX_RE.test(op)
}

export async function callOperation(
  slug,
  operation,
  { input = {}, idempotencyKey, autoKey = false, storePath = defaultStorePath(), fetcher = fetch } = {},
) {
  const site = await getSiteConfig(slug, storePath)
  const headers = { 'X-A7s-Channel': 'cli' }
  const shouldAutoKey = autoKey && !isLikelyReadOperation(operation)
  const effectiveKey = idempotencyKey || (shouldAutoKey ? `cli-${randomUUID()}` : undefined)
  if (effectiveKey) {
    if (!IDEMPOTENCY_PATTERN.test(effectiveKey)) {
      throw new Error('Idempotency key must match /^[A-Za-z0-9_.:-]{8,128}$/.')
    }
    headers['Idempotency-Key'] = effectiveKey
  }
  const res = await adminHttp(site.origin, '/api/owner/agent/execute', site.key, {
    method: 'POST',
    headers,
    body: {
      operation,
      input,
      ...(effectiveKey ? { idempotencyKey: effectiveKey } : {}),
    },
    fetcher,
  })
  const data = await res.json().catch(() => ({}))
  return {
    status: res.status,
    requestId: res.headers.get('X-Request-Id'),
    replayed: res.headers.get('Idempotency-Replayed') === 'true',
    idempotencyKey: effectiveKey ?? null,
    body: data,
  }
}

export async function forwardMcpRpc(slug, rpcMessage, { storePath = defaultStorePath(), fetcher = fetch } = {}) {
  const site = await getSiteConfig(slug, storePath)
  const res = await adminHttp(site.origin, '/api/owner/agent/mcp', site.key, {
    method: 'POST',
    headers: { 'MCP-Protocol-Version': MCP_PROTOCOL_VERSION },
    body: rpcMessage,
    fetcher,
  })
  if (res.status === 202) return null
  const text = await res.text()
  const requestId =
    rpcMessage && (typeof rpcMessage.id === 'string' || Number.isInteger(rpcMessage.id))
      ? rpcMessage.id
      : null
  let parsed = null
  if (text.trim()) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }
  if (parsed && typeof parsed === 'object' && parsed.jsonrpc === '2.0') {
    return parsed
  }
  if (!res.ok) {
    if (requestId === null) return null
    const detail = parsed && typeof parsed === 'object' ? parsed : {}
    return {
      jsonrpc: '2.0',
      id: requestId,
      error: {
        code: -32000,
        message: redactSecrets(detail.message ?? detail.error ?? `HTTP ${res.status} from MCP endpoint`),
        data: {
          httpStatus: res.status,
          ...(typeof detail.error === 'string' ? { error: detail.error } : {}),
        },
      },
    }
  }
  if (!text.trim()) return null
  if (requestId === null) return null
  return {
    jsonrpc: '2.0',
    id: requestId,
    error: { code: -32603, message: 'Unexpected non-JSON-RPC response from remote MCP server.' },
  }
}

async function readStdinText() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

export function parseFlags(args) {
  const flags = {}
  const positionals = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--key' || arg.startsWith('--key=')) {
      throw new Error('Never pass API keys via CLI arguments. Pipe the key via stdin instead.')
    }
    if (arg === '--auto-key') {
      flags.autoKey = true
      continue
    }
    if (arg.startsWith('--')) {
      const name = arg.slice(2)
      const value = args[i + 1]
      if (value === undefined) throw new Error(`Missing value for --${name}`)
      flags[name] = value
      i += 1
      continue
    }
    positionals.push(arg)
  }
  return { flags, positionals }
}

export async function runStdioMcpBridge(slug, options = {}) {
  // Validate site config before entering JSON-RPC stdio loop (never write diagnostics to stdout).
  if (!options.forward) await getSiteConfig(slug)
  const input = options.input ?? process.stdin
  const writeLine =
    typeof options.writeLine === 'function' ? options.writeLine : line => process.stdout.write(line + '\n')
  const forward = typeof options.forward === 'function' ? options.forward : forwardMcpRpc

  const handleLine = async line => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      writeLine(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }))
      return
    }
    try {
      const reply = await forward(slug, message)
      if (reply !== null) writeLine(JSON.stringify(reply))
    } catch (error) {
      const id = message && (typeof message.id === 'string' || Number.isInteger(message.id)) ? message.id : null
      if (id !== null) {
        writeLine(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            error: { code: -32000, message: redactSecrets(error?.message ?? 'MCP bridge error') },
          }),
        )
      }
    }
  }

  const pending = new Set()
  const rl = createInterface({ input, crlfDelay: Infinity })
  for await (const rawLine of rl) {
    const line = String(rawLine).trim()
    if (!line) continue
    const task = handleLine(line).finally(() => {
      pending.delete(task)
    })
    pending.add(task)
  }
  if (pending.size > 0) await Promise.allSettled([...pending])
}

async function main() {
  const { flags, positionals } = parseFlags(process.argv.slice(2))
  const [command, ...rest] = positionals

  if (!command || command === 'help') {
    process.stdout.write(
      [
        'FreeStack Site Admin Client (zero dependencies)',
        'Commands:',
        '  add <slug> <origin>                     Verify key from stdin and store (0600)',
        '  list                                    List configured site slugs and origins',
        '  remove <slug>                           Remove a site from the local store',
        '  ops <slug>                              List authorized operations for a site',
        '  call <slug> <op> [--input JSON] [--input-file PATH] [--idempotency-key KEY] [--auto-key]',
        '  mcp <slug>                              Start local stdio MCP bridge',
      ].join('\n') + '\n',
    )
    return
  }

  if (command === 'add') {
    const [slug, origin] = rest
    if (!slug || !origin) throw new Error('Usage: printf "%s\\n" "$KEY" | node admin-client.mjs add <slug> <origin>')
    const rawKey = await readStdinText()
    const result = await addSiteFromKey({ slug, origin, rawKey })
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    return
  }

  if (command === 'list') {
    const store = await readStore()
    const items = Object.entries(store.sites).map(([slug, meta]) => ({
      slug,
      origin: meta.origin,
      actorId: meta.actorId ?? null,
      operationCount: meta.operationCount ?? null,
      addedAt: meta.addedAt ?? null,
    }))
    process.stdout.write(JSON.stringify({ sites: items }, null, 2) + '\n')
    return
  }

  if (command === 'remove') {
    const [slug] = rest
    if (!slug) throw new Error('Usage: node admin-client.mjs remove <slug>')
    const safeSlug = assertValidSlug(slug)
    const store = await readStore()
    const existed = Object.hasOwn(store.sites, safeSlug)
    delete store.sites[safeSlug]
    await writeStoreAtomic(store)
    process.stdout.write(JSON.stringify({ ok: true, slug: safeSlug, removed: existed }, null, 2) + '\n')
    return
  }

  if (command === 'ops') {
    const [slug] = rest
    if (!slug) throw new Error('Usage: node admin-client.mjs ops <slug>')
    const catalog = await fetchOperations(slug)
    process.stdout.write(JSON.stringify(catalog, null, 2) + '\n')
    return
  }

  if (command === 'call') {
    const [slug, operation] = rest
    if (!slug || !operation) throw new Error('Usage: node admin-client.mjs call <slug> <operation> [--input JSON]')
    let input = {}
    if (flags['input-file']) {
      input = JSON.parse(await readFile(flags['input-file'], 'utf8'))
    } else if (flags.input) {
      input = JSON.parse(flags.input)
    }
    const outcome = await callOperation(slug, operation, {
      input,
      idempotencyKey: flags['idempotency-key'],
      autoKey: flags.autoKey === true || !flags['idempotency-key'],
    })
    if (outcome.idempotencyKey) {
      process.stderr.write(`Idempotency-Key: ${outcome.idempotencyKey}\n`)
    }
    process.stdout.write(JSON.stringify(outcome, null, 2) + '\n')
    if (outcome.status >= 400) process.exitCode = 1
    return
  }

  if (command === 'mcp') {
    const [slug] = rest
    if (!slug) throw new Error('Usage: node admin-client.mjs mcp <slug>')
    await runStdioMcpBridge(slug)
    return
  }

  throw new Error(`Unknown command "${command}". Run "help" for usage.`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    process.stderr.write(redactSecrets(error instanceof Error ? error.message : String(error)) + '\n')
    process.exitCode = 1
  })
}

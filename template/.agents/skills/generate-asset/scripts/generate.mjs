#!/usr/bin/env node
/**
 * Zero-dependency Node 24 static asset generator for FreeStack projects.
 * Default backend: EvoLink API (`https://api.evolink.ai`) using `EVOLINK_API_KEY`
 * read from process.env or untracked `.dev.vars`.
 *
 * Strictly validates API base URLs, output symlink safety, image Content-Type,
 * streaming byte limits, and download host allowlists without printing secrets.
 */
import { realpathSync } from 'node:fs'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, extname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const DEFAULT_BASE_URL = 'https://api.evolink.ai'
const DEFAULT_MODEL = 'gpt-4o-image'
const DEFAULT_ALLOWED_API_HOSTS = new Set(['api.evolink.ai', 'direct.evolink.ai'])
const DEFAULT_ALLOWED_HOSTS = ['files.evolink.ai', 'cdn.evolink.ai']
const REQUEST_TIMEOUT_MS = 30_000
const DOWNLOAD_TIMEOUT_MS = 60_000
const MAX_IMAGE_BYTES = 25 * 1024 * 1024

function parseCliArgs(argv = process.argv.slice(2)) {
  return parseArgs({
    args: argv,
    options: {
      prompt: { type: 'string' },
      output: { type: 'string' },
      model: { type: 'string', default: DEFAULT_MODEL },
      size: { type: 'string', default: '16:9' },
      'base-url': { type: 'string' },
      'allow-custom-base-url': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  }).values
}

function printHelp() {
  process.stdout.write(
    [
      'Usage: node .agents/skills/generate-asset/scripts/generate.mjs \\',
      '  --prompt "<description>" --output public/assets/<file.png> [--size 16:9] [--model <id>] [--dry-run]',
      '',
      'Reads EVOLINK_API_KEY from environment or local untracked .dev.vars.',
      'Validates HTTPS API base URL, ancestor symlinks, image Content-Type, 25 MiB cap, and download hosts.',
    ].join('\n') + '\n',
  )
}

async function loadDevVars(cwd) {
  const vars = {}
  try {
    const content = await readFile(resolve(cwd, '.dev.vars'), 'utf8')
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const key = line.slice(0, eq).trim()
      let val = line.slice(eq + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      vars[key] = val
    }
  } catch {
    // Missing .dev.vars is fine if key is set in env or running --dry-run.
  }
  return vars
}

async function loadAllowedHosts(cwd) {
  const hosts = new Set(DEFAULT_ALLOWED_HOSTS)
  try {
    const site = JSON.parse(await readFile(resolve(cwd, 'site.config.json'), 'utf8'))
    const configured = site?.media?.outputHosts
    if (Array.isArray(configured)) {
      for (const host of configured) {
        if (typeof host === 'string' && host.trim()) hosts.add(host.trim().toLowerCase())
      }
    }
  } catch {
    // Use default allowlist.
  }
  return hosts
}

function isPrivateIpv4Octets(a, b) {
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // Link-local & cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true // RFC1918 172.16.0.0/12
  if (a === 192 && b === 168) return true // RFC1918 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  return false
}

function isBlockedPrivateOrLoopbackHost(rawHost) {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '::' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    host === '0:0:0:0:0:0:0:0'
  ) {
    return true
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map(Number)
    if (octets.some(o => o < 0 || o > 255)) return true
    return isPrivateIpv4Octets(octets[0], octets[1])
  }
  if (host.includes(':')) {
    // IPv4-mapped IPv6 (e.g. ::ffff:169.254.169.254 or normalized ::ffff:a9fe:a9fe)
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1], 16)
      return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff)
    }
    const mappedV4 = host.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
    if (mappedV4) {
      return isPrivateIpv4Octets(Number(mappedV4[1]), Number(mappedV4[2]))
    }
    const firstHextet = host.split(':')[0] || '0'
    if (/^[0-9a-f]{1,4}$/.test(firstHextet)) {
      const val = Number.parseInt(firstHextet, 16)
      // fc00::/7 (ULA private) or fe80::/10 (link-local)
      if ((val & 0xfe00) === 0xfc00 || (val & 0xffc0) === 0xfe80) return true
    }
  }
  return false
}

export function assertSafeBaseUrl(rawUrl, { allowCustomHost = false } = {}) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid API base URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`API base URL must use https: protocol (got ${parsed.protocol}).`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('API base URL must not contain userinfo credentials.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('API base URL must not contain query parameters or fragments.')
  }
  const host = parsed.hostname.toLowerCase()
  if (isBlockedPrivateOrLoopbackHost(host)) {
    throw new Error(`Refusing loopback, private, or link-local API base URL host "${host}".`)
  }
  if (!allowCustomHost && !DEFAULT_ALLOWED_API_HOSTS.has(host)) {
    throw new Error(`Refusing unapproved API base URL host "${host}". Pass --allow-custom-base-url to override explicitly.`)
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '')
}

export async function assertSafeOutputPath(cwd, outputArg) {
  const root = resolve(cwd)
  const target = resolve(root, outputArg)
  const rel = relative(root, target)
  if (!rel || rel.startsWith('..') || rel.startsWith(sep)) {
    throw new Error(`Refusing output path outside project directory: ${outputArg}`)
  }
  const ext = extname(target).toLowerCase()
  if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    throw new Error(`Output file must end with .png, .jpg, .jpeg, or .webp (got "${ext || 'none'}").`)
  }
  // Walk every ancestor segment from root to target and refuse symbolic links.
  let cursor = root
  for (const part of rel.split(sep)) {
    cursor = resolve(cursor, part)
    try {
      const stat = await lstat(cursor)
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing symbolic link in output path: ${part}`)
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') break
      throw error
    }
  }
  return target
}

function assertAllowedDownloadUrl(rawUrl, allowedHosts) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('Provider returned an invalid image URL.')
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Refusing non-HTTPS image URL: ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('Refusing image URL containing embedded credentials.')
  }
  if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Refusing image download from unapproved host "${parsed.hostname}".`)
  }
  return parsed.toString()
}

export function detectImageMagicFormat(buffer) {
  if (!buffer || buffer.byteLength < 12) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png'
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg'
  }
  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'webp'
  }
  return null
}

export function assertValidImageMagicBytes(buffer) {
  const format = detectImageMagicFormat(buffer)
  if (!format) {
    throw new Error('Downloaded payload failed image magic-byte verification (expected PNG, JPEG, or WebP).')
  }
  return format
}

export async function readBoundedImageBuffer(response, maxBytes = MAX_IMAGE_BYTES) {
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
  if (!contentType.startsWith('image/')) {
    throw new Error(`Refusing non-image Content-Type "${contentType || 'missing'}".`)
  }
  const declaredLength = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error(`Image exceeds ${maxBytes} byte safety limit.`)
  }
  if (!response.body) {
    throw new Error('Downloaded image response had no body.')
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error(`Image stream exceeded ${maxBytes} byte safety limit.`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) {
    throw new Error('Downloaded image was empty.')
  }
  const buffer = Buffer.concat(chunks, total)
  assertValidImageMagicBytes(buffer)
  return buffer
}

async function pollTask(baseUrl, apiKey, taskId) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const res = await fetch(`${baseUrl}/v1/tasks/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`EvoLink task poll failed with HTTP ${res.status}.`)
    const data = await res.json()
    const status = String(data?.status ?? data?.data?.status ?? '').toLowerCase()
    const results = data?.results ?? data?.data?.results ?? data?.output ?? []
    if (status === 'completed' || status === 'succeeded') {
      const url = Array.isArray(results) ? results[0] : (typeof results === 'string' ? results : results?.url)
      if (typeof url === 'string' && url) return url
      throw new Error('EvoLink task completed without an output image URL.')
    }
    if (status === 'failed' || status === 'error') {
      throw new Error(`EvoLink generation failed: ${data?.error?.message ?? data?.message ?? 'unknown error'}`)
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 2500))
  }
  throw new Error('Timed out waiting for EvoLink image task completion.')
}

async function main() {
  const values = parseCliArgs()
  if (values.help) {
    printHelp()
    return
  }
  if (!values.prompt?.trim()) {
    throw new Error('Missing required --prompt argument.')
  }
  if (!values.output?.trim()) {
    throw new Error('Missing required --output argument (for example: public/assets/hero.png).')
  }

  const cwd = process.cwd()
  const outputPath = await assertSafeOutputPath(cwd, values.output)
  const devVars = await loadDevVars(cwd)
  const allowedHosts = await loadAllowedHosts(cwd)
  const rawBaseUrl = values['base-url'] || process.env.EVOLINK_BASE_URL || devVars.EVOLINK_BASE_URL || DEFAULT_BASE_URL
  const baseUrl = assertSafeBaseUrl(rawBaseUrl, { allowCustomHost: values['allow-custom-base-url'] })
  const apiKey = process.env.EVOLINK_API_KEY || devVars.EVOLINK_API_KEY || ''

  const summary = {
    dryRun: values['dry-run'],
    provider: 'evolink',
    baseUrl,
    model: values.model,
    size: values.size,
    output: outputPath,
    apiKeyConfigured: Boolean(apiKey),
    allowedHosts: [...allowedHosts],
  }

  if (values['dry-run']) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
    return
  }

  if (!apiKey) {
    throw new Error('EVOLINK_API_KEY is not set in environment or .dev.vars. Prefer EvoLink MCP (https://mcp.evolink.ai/mcp) or configure EVOLINK_API_KEY in local .dev.vars.')
  }

  const response = await fetch(`${baseUrl}/v1/images/generations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    body: JSON.stringify({
      model: values.model,
      prompt: values.prompt.trim(),
      size: values.size,
      n: 1,
    }),
  })

  if (!response.ok) {
    throw new Error(`EvoLink generation request failed with HTTP ${response.status}.`)
  }
  const payload = await response.json()

  let imageUrl = payload?.data?.[0]?.url ?? payload?.results?.[0] ?? null
  if (!imageUrl && (payload?.id || payload?.task_id || payload?.data?.id)) {
    const taskId = payload.id ?? payload.task_id ?? payload.data.id
    imageUrl = await pollTask(baseUrl, apiKey, String(taskId))
  }
  if (!imageUrl) {
    throw new Error('Provider response did not include an image URL or pollable task ID.')
  }

  const safeUrl = assertAllowedDownloadUrl(imageUrl, allowedHosts)
  const binaryRes = await fetch(safeUrl, {
    redirect: 'error',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  })
  if (!binaryRes.ok) {
    throw new Error(`Failed to download generated image (HTTP ${binaryRes.status}).`)
  }
  const buffer = await readBoundedImageBuffer(binaryRes)
  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, buffer)
  process.stdout.write(JSON.stringify({ ok: true, output: outputPath, bytes: buffer.byteLength, host: new URL(safeUrl).hostname }) + '\n')
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
    process.exitCode = 1
  })
}

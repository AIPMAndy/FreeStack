#!/usr/bin/env node
/**
 * Zero-dependency Node 24 CLI for FreeStack DESIGN.md workflows.
 *
 * Commands:
 *   pnpm design:use --list [--category <cat>] [--curated] [--json]
 *   pnpm design:use <slug> [--offline] [--mode system|light|dark] [--dry-run] [--json]
 *   pnpm design:compile [--input DESIGN.md] [--output src/styles/design-tokens.css] [--dry-run] [--json]
 *
 * Security invariants:
 * - Hardcoded raw.githubusercontent.com upstream prefix (zero arbitrary URL fetch).
 * - Strict slug allowlist + catalog validation (no path traversal, no forbidden slugs).
 * - redirect: 'error', 15s timeout, 512 KiB streaming cap.
 * - Ancestor lstat symbolic-link check before every read/write inside the project root.
 */
import { realpathSync } from 'node:fs'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { compileDesignMarkdown, isValidDesignSlug } from './design-compiler.mjs'

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url))
const CATALOG_PATH = join(SCRIPTS_DIR, 'design-catalog.json')
const CURATED_DIR = join(SCRIPTS_DIR, 'design-curated')
const UPSTREAM_RAW_PREFIX =
  'https://raw.githubusercontent.com/VoltAgent/awesome-design-md/main/design-md/'
const FETCH_TIMEOUT_MS = 15_000
const MAX_DESIGN_MD_BYTES = 512 * 1024
const VALID_MODES = new Set(['system', 'light', 'dark'])

export async function loadDesignCatalog(catalogPath = CATALOG_PATH) {
  const raw = await readFile(catalogPath, 'utf8')
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed.items)) {
    throw new Error('Invalid design-catalog.json format.')
  }
  return parsed
}

export function buildUpstreamDesignUrl(slug) {
  if (!isValidDesignSlug(slug)) {
    throw new Error(`Invalid or disallowed design slug: "${slug}".`)
  }
  const url = new URL(`${encodeURIComponent(slug)}/DESIGN.md`, UPSTREAM_RAW_PREFIX)
  if (url.origin !== 'https://raw.githubusercontent.com') {
    throw new Error('Unexpected upstream origin.')
  }
  return url.toString()
}

export async function assertSafeProjectPath(projectRoot, relativePath) {
  const root = resolve(projectRoot)
  const target = resolve(root, relativePath)
  const rel = relative(root, target)
  if (!rel || rel.startsWith('..') || rel.startsWith(sep)) {
    throw new Error(`Refusing path outside project root: ${relativePath}`)
  }
  let cursor = root
  for (const segment of rel.split(sep)) {
    cursor = resolve(cursor, segment)
    try {
      const stat = await lstat(cursor)
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing symbolic link in path: ${relativePath}`)
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') break
      throw error
    }
  }
  return target
}

async function readBoundedText(response, maxBytes = MAX_DESIGN_MD_BYTES) {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Upstream DESIGN.md exceeds ${maxBytes} byte safety limit.`)
  }
  if (!response.body) {
    throw new Error('Upstream response had an empty body.')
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
        throw new Error(`Upstream DESIGN.md stream exceeded ${maxBytes} byte safety limit.`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) throw new Error('Upstream DESIGN.md was empty.')
  return Buffer.concat(chunks, total).toString('utf8')
}

export async function readCuratedDesignMarkdown(slug, curatedDir = CURATED_DIR) {
  if (!isValidDesignSlug(slug)) return null
  const filePath = join(curatedDir, slug, 'DESIGN.md')
  try {
    const stat = await lstat(filePath)
    if (!stat.isFile() || stat.isSymbolicLink()) return null
    return await readFile(filePath, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

export async function resolveDesignMarkdown(
  slug,
  {
    offline = false,
    preferCurated = false,
    curatedDir = CURATED_DIR,
    fetchImpl = fetch,
  } = {},
) {
  const catalog = await loadDesignCatalog()
  const entry = catalog.items.find(item => item.slug === slug)
  if (!entry) {
    throw new Error(
      `Unknown design slug "${slug}". Run "pnpm design:use -- --list" to see all ${catalog.total} available designs.`,
    )
  }

  const curatedMd = await readCuratedDesignMarkdown(slug, curatedDir)
  if (offline || (preferCurated && curatedMd)) {
    if (curatedMd) {
      return { markdown: curatedMd, source: 'curated', entry }
    }
    const available = (catalog.curatedSlugs ?? []).join(', ')
    throw new Error(
      `Design "${slug}" is not in the offline curated pack. Available offline slugs: ${available}.`,
    )
  }

  const upstreamUrl = buildUpstreamDesignUrl(slug)
  try {
    const res = await fetchImpl(upstreamUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'text/plain, text/markdown;q=0.9' },
    })
    if (!res.ok) {
      throw new Error(`Upstream returned HTTP ${res.status}`)
    }
    const markdown = await readBoundedText(res)
    return { markdown, source: 'remote', entry }
  } catch (error) {
    if (curatedMd) {
      return {
        markdown: curatedMd,
        source: 'curated-fallback',
        fallbackReason: error instanceof Error ? error.message : String(error),
        entry,
      }
    }
    throw new Error(
      `Failed to fetch DESIGN.md for "${slug}" (${error instanceof Error ? error.message : String(error)}). ` +
        `For offline use, choose one of the 10 built-in MIT curated designs: ${(catalog.curatedSlugs ?? []).join(', ')}.`,
    )
  }
}

export async function applyDesignToProject({
  projectRoot,
  slug,
  mode,
  offline = false,
  preferCurated = false,
  dryRun = false,
  fetchImpl = fetch,
}) {
  const resolved = await resolveDesignMarkdown(slug, { offline, preferCurated, fetchImpl })
  const compiled = compileDesignMarkdown(resolved.markdown, { slug, presetId: 'design-md' })
  const targetMode = mode && VALID_MODES.has(mode) ? mode : compiled.defaultMode

  const designMdPath = await assertSafeProjectPath(projectRoot, 'DESIGN.md')
  const tokensCssPath = await assertSafeProjectPath(projectRoot, 'src/styles/design-tokens.css')
  const siteConfigPath = await assertSafeProjectPath(projectRoot, 'site.config.json')

  let nextSiteConfigText = null
  try {
    const currentSite = JSON.parse(await readFile(siteConfigPath, 'utf8'))
    const updatedSite = {
      ...currentSite,
      theme: {
        ...(currentSite.theme && typeof currentSite.theme === 'object' ? currentSite.theme : {}),
        preset: 'design-md',
        designSlug: slug,
        mode: targetMode,
      },
    }
    nextSiteConfigText = `${JSON.stringify(updatedSite, null, 2)}\n`
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  if (!dryRun) {
    await mkdir(dirname(tokensCssPath), { recursive: true })
    await writeFile(designMdPath, resolved.markdown, 'utf8')
    await writeFile(tokensCssPath, compiled.css, 'utf8')
    if (nextSiteConfigText !== null) {
      await writeFile(siteConfigPath, nextSiteConfigText, 'utf8')
    }
  }

  return {
    ok: true,
    dryRun,
    slug,
    name: resolved.entry.name,
    category: resolved.entry.category,
    license: resolved.entry.license,
    source: resolved.source,
    ...(resolved.fallbackReason ? { fallbackReason: resolved.fallbackReason } : {}),
    mode: targetMode,
    radius: `${compiled.radius}px`,
    fontCharacter: compiled.fonts.fontCharacter,
    swatches: compiled.swatches,
    audit: compiled.audit,
    files: ['DESIGN.md', 'src/styles/design-tokens.css', ...(nextSiteConfigText ? ['site.config.json'] : [])],
    brandNotice:
      'Replace all third-party brand names, logos, domains, and copy with your own product identity.',
  }
}

export async function compileLocalDesign({
  projectRoot,
  input = 'DESIGN.md',
  output = 'src/styles/design-tokens.css',
  dryRun = false,
}) {
  const inputPath = await assertSafeProjectPath(projectRoot, input)
  const outputPath = await assertSafeProjectPath(projectRoot, output)
  const markdown = await readFile(inputPath, 'utf8')
  const compiled = compileDesignMarkdown(markdown, { slug: 'local', presetId: 'design-md' })
  if (!dryRun) {
    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(outputPath, compiled.css, 'utf8')
  }
  return {
    ok: true,
    dryRun,
    input,
    output,
    format: compiled.format,
    defaultMode: compiled.defaultMode,
    radius: `${compiled.radius}px`,
    fontCharacter: compiled.fonts.fontCharacter,
    swatches: compiled.swatches,
    audit: compiled.audit,
  }
}

function printHelp() {
  process.stdout.write(
    [
      'FreeStack · DESIGN.md CLI',
      '',
      'Usage:',
      '  pnpm design:use -- --list [--category <cat>] [--curated] [--json]',
      '  pnpm design:use <slug> [--offline] [--mode system|light|dark] [--dry-run] [--json]',
      '  pnpm design:compile [--input DESIGN.md] [--output src/styles/design-tokens.css] [--dry-run] [--json]',
      '',
      'Offline MIT curated slugs: airbnb, apple, claude, clickhouse, ibm, posthog, resend, supabase, vercel, wise',
    ].join('\n') + '\n',
  )
}

async function main() {
  const rawArgs = process.argv.slice(2)
  const subcommand = rawArgs[0] && !rawArgs[0].startsWith('-') ? rawArgs[0] : 'use'
  const rawRest = rawArgs[0] && !rawArgs[0].startsWith('-') ? rawArgs.slice(1) : rawArgs
  // pnpm forwards a literal `--` separator to script args; strip one leading `--` so both
  // `pnpm design:use --list` and `pnpm run design:use -- --list` work identically.
  const rest = rawRest[0] === '--' ? rawRest.slice(1) : rawRest

  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      list: { type: 'boolean', default: false },
      category: { type: 'string' },
      curated: { type: 'boolean', default: false },
      offline: { type: 'boolean', default: false },
      mode: { type: 'string' },
      input: { type: 'string', default: 'DESIGN.md' },
      output: { type: 'string', default: 'src/styles/design-tokens.css' },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })

  if (values.help || subcommand === 'help') {
    printHelp()
    return
  }

  const projectRoot = process.cwd()

  if (subcommand === 'list' || values.list) {
    const catalog = await loadDesignCatalog()
    let items = catalog.items
    if (values.category) {
      const targetCat = values.category.trim().toLowerCase()
      items = items.filter(item => item.category === targetCat)
    }
    if (values.curated) {
      items = items.filter(item => item.curated)
    }
    if (values.json) {
      process.stdout.write(`${JSON.stringify({ total: items.length, items }, null, 2)}\n`)
      return
    }
    for (const item of items) {
      const tag = item.curated ? '[curated-MIT]' : `[${item.license}]`
      process.stdout.write(
        `${item.slug.padEnd(16)} ${item.category.padEnd(10)} ${item.mode.padEnd(5)} ${tag.padEnd(14)} ${item.name} — ${item.summary}\n`,
      )
    }
    process.stdout.write(`\nTotal: ${items.length} designs\n`)
    return
  }

  if (subcommand === 'compile') {
    const result = await compileLocalDesign({
      projectRoot,
      input: values.input,
      output: values.output,
      dryRun: values['dry-run'],
    })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }

  if (subcommand === 'use') {
    const slug = positionals[0]
    if (!slug) {
      throw new Error('Provide a design slug (e.g. "pnpm design:use apple") or pass "--list".')
    }
    if (values.mode && !VALID_MODES.has(values.mode)) {
      throw new Error(`Invalid --mode "${values.mode}". Expected system, light, or dark.`)
    }
    const result = await applyDesignToProject({
      projectRoot,
      slug,
      mode: values.mode,
      offline: values.offline,
      dryRun: values['dry-run'],
    })
    if (values.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
      return
    }
    process.stdout.write(
      [
        `Applied DESIGN.md: ${result.name} (${result.slug}) via ${result.source}`,
        `Mode: ${result.mode} | Radius: ${result.radius} | Type: ${result.fontCharacter}`,
        `Light swatches: bg=${result.swatches.light.bg} primary=${result.swatches.light.primary} (btn ${result.audit.light.primaryButtonContrast}:1, text ${result.audit.light.textContrast}:1)`,
        `Dark swatches:  bg=${result.swatches.dark.bg} primary=${result.swatches.dark.primary} (btn ${result.audit.dark.primaryButtonContrast}:1, text ${result.audit.dark.textContrast}:1)`,
        `Files: ${result.files.join(', ')}${result.dryRun ? ' (dry-run)' : ''}`,
        `Next: ${result.brandNotice}`,
      ].join('\n') + '\n',
    )
    return
  }

  throw new Error(`Unknown subcommand "${subcommand}". Run with --help for usage.`)
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

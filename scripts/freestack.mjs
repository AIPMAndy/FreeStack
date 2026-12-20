#!/usr/bin/env node
/**
 * FreeStack command line entry.
 *
 * A tiny, zero-dependency façade over the repository's proven scripts so every
 * FreeStack workflow can be reached through one memorable command:
 *   freestack create  → scripts/create.mjs
 *   freestack upgrade → scripts/upgrade.mjs
 *   freestack doctor  → environment and checkout health check
 *   freestack info    → version, generator identity, and layout facts
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const readText = path => readFileSync(join(root, path), 'utf8')
const readJson = path => JSON.parse(readText(path))

const HELP = `FreeStack — MIT AI product starter for Cloudflare

Usage:
  freestack <command> [options]

Commands:
  create [options]    Generate or extend a project (forwards to scripts/create.mjs)
  upgrade [options]   Plan or apply template upgrades (forwards to scripts/upgrade.mjs)
  doctor [--json]     Check Node, checkout integrity, and version consistency
  info [--json]       Show version, generator identity, and repository facts
  version             Print the FreeStack version
  help                Show this help

Examples:
  freestack create --target ../my-product --preset launch-assistant --plan
  freestack create --target ../my-product --modules image,video,tts,agent-api,a7s
  freestack doctor --json
`

function packageMeta() {
  return readJson('package.json')
}

function infoObject() {
  const pkg = packageMeta()
  let starter = {}
  try { starter = readJson('template/starter.json') } catch {}
  let templatePkg = {}
  try { templatePkg = readJson('template/package.json') } catch {}
  return {
    name: 'FreeStack',
    version: pkg.version,
    generator: starter.generator ?? 'freestack',
    templateVersion: templatePkg.version ?? null,
    license: pkg.license,
    repository: pkg.repository?.url ?? null,
    packageManager: pkg.packageManager ?? null,
    node: process.version,
    nodeRequirement: pkg.engines?.node ?? null,
  }
}

function check(id, label, ok, detail) {
  return { id, label, ok: Boolean(ok), detail }
}

function doctorChecks() {
  const pkg = packageMeta()
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const requiredMajor = Number(/(\d+)/.exec(String(pkg.engines?.node ?? '>=24'))?.[1] ?? 24)
  const checks = [
    check('node', 'Node.js 24+', nodeMajor >= requiredMajor, `running ${process.version}, requires ${pkg.engines?.node ?? '>=24.0.0'}`),
  ]

  const requiredFiles = [
    'LICENSE',
    'scripts/create.mjs',
    'scripts/upgrade.mjs',
    'template/package.json',
    'template/starter.json',
    'template/src/starter-meta.ts',
    'template/site.config.json',
  ]
  for (const file of requiredFiles) {
    checks.push(check('file:' + file, `Present: ${file}`, existsSync(join(root, file)), file))
  }

  let version = null
  let templateVersion = null
  let starterVersion = null
  let starterGenerator = null
  let metaVersion = null
  let metaGenerator = null
  let packageManager = null
  try {
    const rootPkg = pkg
    version = rootPkg.version
    packageManager = rootPkg.packageManager ?? null
    templateVersion = readJson('template/package.json').version
    const starter = readJson('template/starter.json')
    starterVersion = starter.version
    starterGenerator = starter.generator
    const meta = readText('template/src/starter-meta.ts')
    metaVersion = /version:\s*'([^']+)'/.exec(meta)?.[1] ?? null
    metaGenerator = /generator:\s*'([^']+)'/.exec(meta)?.[1] ?? null
  } catch (error) {
    checks.push(check('read:metadata', 'Metadata readable', false, error.message))
  }

  const versions = [version, templateVersion, starterVersion, metaVersion].filter(Boolean)
  const aligned = versions.length === 4 && new Set(versions).size === 1
  checks.push(check('version', 'Version aligned across root, template, starter, and starter-meta', aligned, versions.join(' / ')))
  checks.push(check('generator', 'New projects emit generator=freestack', starterGenerator === 'freestack' && metaGenerator === 'freestack', `${starterGenerator} / ${metaGenerator}`))
  checks.push(check('packageManager', 'pnpm packageManager pin declared', typeof packageManager === 'string' && packageManager.startsWith('pnpm@'), String(packageManager)))

  const siteConfig = (() => { try { return readJson('template/site.config.json') } catch { return null } })()
  checks.push(check('theme', 'Default theme preset is freestack', siteConfig?.theme?.preset === 'freestack', String(siteConfig?.theme?.preset)))

  // Theme definition consistency
  let themeDefinitionFound = false
  try {
    const themeSrc = readText('template/src/theme.ts')
    themeDefinitionFound = /id:\s*['"]freestack['"]/.test(themeSrc) && /label:\s*['"]FreeStack Jade['"]/.test(themeSrc)
  } catch {}
  checks.push(check('theme:def', 'FreeStack Jade theme defined in theme.ts', themeDefinitionFound, themeDefinitionFound ? 'found' : 'missing'))

  // Documentation presence
  const requiredDocs = ['README.md', 'README.zh-CN.md', 'START.md', 'docs/FREESTACK.md', 'docs/FREESTACK.zh-CN.md', 'ATTRIBUTION.md', 'CHANGELOG.md']
  for (const doc of requiredDocs) {
    checks.push(check('doc:' + doc, `Doc present: ${doc}`, existsSync(join(root, doc)), doc))
  }

  // Template AGENTS.md shipped
  checks.push(check('template:agents', 'template/AGENTS.md ships to generated projects', existsSync(join(root, 'template/AGENTS.md')), 'template/AGENTS.md'))

  return { ok: checks.every(item => item.ok), checks }
}

function printer(json) {
  return payload => {
    if (json) process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
    else if (typeof payload === 'string') process.stdout.write(payload.endsWith('\n') ? payload : payload + '\n')
    else process.stdout.write(JSON.stringify(payload) + '\n')
  }
}

function forward(script, args) {
  const result = spawnSync(process.execPath, [join(root, 'scripts', script), ...args], { stdio: 'inherit' })
  if (result.error) {
    process.stderr.write(`${result.error.message}\n`)
    return 1
  }
  return result.status ?? 1
}

function main(argv) {
  const [command, ...rest] = argv
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(HELP)
    return 0
  }
  if (command === 'version' || command === '--version' || command === '-v') {
    process.stdout.write(packageMeta().version + '\n')
    return 0
  }
  const wantsJson = rest.includes('--json')
  if (command === 'info') {
    const info = infoObject()
    if (wantsJson) printer(true)(info)
    else {
      process.stdout.write([
        `FreeStack ${info.version} (${info.license})`,
        `Generator: ${info.generator}`,
        `Template version: ${info.templateVersion ?? 'unknown'}`,
        `Node: ${info.node} (requires ${info.nodeRequirement})`,
        `Repository: ${info.repository ?? 'unknown'}`,
      ].join('\n') + '\n')
    }
    return 0
  }
  if (command === 'doctor') {
    const report = doctorChecks()
    if (wantsJson) printer(true)(report)
    else {
      for (const item of report.checks) process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.label} — ${item.detail}\n`)
      process.stdout.write(`\n${report.ok ? 'FreeStack checkout is healthy.' : 'FreeStack checkout has issues to fix.'}\n`)
    }
    return report.ok ? 0 : 1
  }
  if (command === 'create' || command === 'generate') return forward('create.mjs', rest)
  if (command === 'upgrade') return forward('upgrade.mjs', rest)
  process.stderr.write(`Unknown command: ${command}\n\n${HELP}`)
  return 1
}

process.exitCode = main(process.argv.slice(2))
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { client, verifyProfile } from './cloudflare.mjs'
import { uuid } from './deployment.mjs'
import { createRedactor, isTier0Table } from './db-pull/redactor.mjs'
import { pullRemoteToLocalShadow, recoverInterruptedSwap, resolvePersistRoot } from './db-pull/shadow-builder.mjs'
import { buildPullPlan, createRemoteD1Reader } from './db-pull/source-d1.mjs'

const FORBIDDEN_FLAGS = ['--no-redact', '--skip-redact', '--allow-raw-pii', '--unsafe-raw', '--no-sanitize']
const LOOPBACK_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/

function printHelp() {
  process.stdout.write([
    'Usage: node scripts/db-pull-local.mjs --from-db <uuid> --profile <cf-profile> [options]',
    '',
    'Pulls a remote Cloudflare D1 database into a single local shard using a same-volume',
    'shadow staging directory, trigger-free data loading, and mandatory Tier-0/Tier-1 redaction.',
    '',
    'Options:',
    '  --from-db <uuid>              Remote D1 database UUID (or set STARTER_COMMERCE_DB_ID)',
    '  --profile <name>              Authenticated single-account cf CLI profile',
    '  --local-db <uuid>             Local target D1 UUID (defaults to preview config or random UUID)',
    '  --local-origin <url>          Local loopback origin (default: http://127.0.0.1:5173)',
    '  --persist-to <dir>            Persist root directory (default: .cloudflare/state)',
    '  --source-env <live|test>      Source environment filter when rewriting to test (default: live)',
    '  --keep-environment            Keep original environment values instead of rewriting live->test',
    '  --keep-backup                 Retain the most recent .pull-bak-* copy after successful swap',
    '  --max-rows <n>                Maximum rows pulled per table (default: 20000)',
    '  --max-total-rows <n>          Maximum total rows pulled across all tables (default: 100000)',
    '  --page-size <n>               Initial rows per D1 raw query page (default: 100)',
    '  --link-local-preview <acctId> Insert starter-local-preview-user into local account membership',
    '  --plan, --dry-run             Preview table counts and redaction matrix without writing locally',
    '  --recover                     Recover an interrupted swap-journal.json and exit',
    '  --yes                         Confirm local dev server is stopped',
    '  --help                        Show this help message',
    '',
    'Note: Tier-0 credential/secret/session redaction is mandatory and cannot be disabled.',
    '',
  ].join('\n'))
}

function readLocalPreviewConfig(cwd) {
  const candidate = resolve(cwd, '.cloudflare', 'commerce-preview-5173.json')
  if (!existsSync(candidate)) return null
  try {
    const data = JSON.parse(readFileSync(candidate, 'utf8'))
    return {
      localDbId: typeof data.localDbId === 'string' && uuid.test(data.localDbId) ? data.localDbId : null,
      origin: typeof data.origin === 'string' && LOOPBACK_ORIGIN_RE.test(data.origin) ? data.origin : null,
    }
  } catch {
    return null
  }
}

export async function runCli(argv = process.argv.slice(2), { cwd = process.cwd(), cfFactory = client, verifyProfileFn = verifyProfile } = {}) {
  for (const arg of argv) {
    const flag = arg.split('=')[0]
    if (FORBIDDEN_FLAGS.includes(flag)) {
      throw new Error(`Flag ${flag} is permanently forbidden. Tier-0 secrets, sessions, and encrypted runtime config are always stripped.`)
    }
  }

  const { values } = parseArgs({
    args: argv,
    options: {
      'from-db': { type: 'string' },
      profile: { type: 'string' },
      'local-db': { type: 'string' },
      'local-origin': { type: 'string' },
      'persist-to': { type: 'string' },
      'source-env': { type: 'string' },
      'keep-environment': { type: 'boolean', default: false },
      'keep-backup': { type: 'boolean', default: false },
      'max-rows': { type: 'string' },
      'max-total-rows': { type: 'string' },
      'page-size': { type: 'string' },
      'link-local-preview': { type: 'string' },
      plan: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      recover: { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })

  if (values.help) {
    printHelp()
    return 0
  }

  const preview = readLocalPreviewConfig(cwd)
  const localOrigin = (values['local-origin'] ?? preview?.origin ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
  if (!LOOPBACK_ORIGIN_RE.test(localOrigin)) {
    throw new Error('Local origin must be an http://127.0.0.1 or http://localhost loopback origin.')
  }

  if (values.recover) {
    const persistRoot = resolvePersistRoot(cwd, values['persist-to'] ?? null)
    const result = recoverInterruptedSwap(persistRoot, { localOrigin, keepEnvironment: values['keep-environment'] })
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    return 0
  }

  const fromDb = (values['from-db'] ?? process.env.STARTER_COMMERCE_DB_ID ?? '').trim()
  if (!uuid.test(fromDb)) {
    throw new Error('Provide a valid remote D1 database UUID via --from-db <uuid> or STARTER_COMMERCE_DB_ID.')
  }

  const profile = (values.profile ?? '').trim()
  if (!profile) {
    throw new Error('Provide an authenticated cf CLI profile via --profile <name>.')
  }

  const sourceEnv = (values['source-env'] ?? 'live').trim()
  if (sourceEnv !== 'live' && sourceEnv !== 'test') {
    throw new Error('Invalid --source-env value. Use "live" or "test".')
  }

  const maxRows = values['max-rows'] ? Number.parseInt(values['max-rows'], 10) : 20_000
  const maxTotalRows = values['max-total-rows'] ? Number.parseInt(values['max-total-rows'], 10) : 100_000
  const pageSize = values['page-size'] ? Number.parseInt(values['page-size'], 10) : 100
  if (!Number.isSafeInteger(maxRows) || maxRows < 1) throw new Error('--max-rows must be a positive integer.')
  if (!Number.isSafeInteger(maxTotalRows) || maxTotalRows < 1) throw new Error('--max-total-rows must be a positive integer.')
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error('--page-size must be a positive integer.')

  const dryRun = Boolean(values.plan || values['dry-run'])
  const cf = await cfFactory(profile)
  verifyProfileFn(cf, profile)

  const remoteReader = createRemoteD1Reader({
    cf,
    dbId: fromDb,
    pageSize,
    onWarning: (msg) => process.stderr.write(`[db:pull-local] ${msg}\n`),
  })

  if (dryRun) {
    const plan = buildPullPlan(remoteReader, {
      isTier0Table,
      sourceEnv,
      maxRows,
      localOrigin,
      keepEnvironment: values['keep-environment'],
    })
    process.stdout.write(JSON.stringify(plan, null, 2) + '\n')
    return 0
  }

  if (!values.yes) {
    throw new Error('Stop any running pnpm dev / cf dev server first, then re-run with --yes to confirm single-shard atomic swap.')
  }

  const localDbId = (values['local-db'] ?? preview?.localDbId ?? randomUUID()).trim()
  if (!uuid.test(localDbId)) {
    throw new Error('Provide a valid RFC UUID via --local-db <uuid>.')
  }

  const redactor = createRedactor({
    localOrigin,
    keepEnvironment: values['keep-environment'],
  })

  const result = pullRemoteToLocalShadow({
    cwd,
    persistTo: values['persist-to'] ?? null,
    cf,
    remoteReader,
    redactor,
    localDbId,
    localOrigin,
    sourceEnv,
    keepEnvironment: values['keep-environment'],
    keepBackup: values['keep-backup'],
    maxRows,
    maxTotalRows,
    linkLocalPreviewAccountId: values['link-local-preview'] ?? null,
  })

  process.stdout.write(JSON.stringify({
    ok: true,
    shard: result.shardFilename,
    localDbId,
    localOrigin,
    mode: values['keep-environment'] ? 'preserved' : 'test',
    buildSummary: result.buildSummary,
    redactionStats: result.redactionStats,
    backupFile: result.backupFile,
    snapshotNote: 'Paginated D1 reads are non-atomic point-in-time snapshots intended for local debugging only, not financial reconciliation.',
    loginNote: 'Remote passwords, sessions, runtime secrets, and login hashes were stripped or replaced. Use local preview sign-in or --link-local-preview <accountId>.',
  }, null, 2) + '\n')
  return 0
}

function isMainModule() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMainModule()) {
  runCli().catch((error) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
    process.exitCode = 1
  })
}

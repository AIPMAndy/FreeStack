import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveCfBinOrThrow } from '../../scripts/cf-bin.mjs'
import { removeOwnedPersistDir, terminateTree } from './stop-server.mjs'

function pickFreePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer()
    server.unref()
    server.on('error', rejectPromise)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close((err) => (err ? rejectPromise(err) : resolvePromise(port)))
    })
  })
}

function runCfSync(cfCli, args, env) {
  const res = spawnSync(process.execPath, [cfCli, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env,
  })
  if (res.error || res.status !== 0) {
    throw new Error(`cf ${args.slice(0, 3).join(' ')} failed: ${res.stderr || res.stdout || res.error?.message}`)
  }
  return res.stdout
}

async function main() {
  const { cli: cfCli } = resolveCfBinOrThrow()
  const runId = process.env.E2E_COMMERCE_RUN_ID || randomBytes(4).toString('hex')
  const dbId = process.env.E2E_COMMERCE_DB_ID || randomUUID()
  const persistDir = process.env.E2E_COMMERCE_PERSIST_DIR || join(tmpdir(), `a7s-commerce-e2e-${runId}`)
  const freePort = await pickFreePort()
  const origin = process.env.E2E_PUBLIC_ORIGIN?.trim() || `http://127.0.0.1:${freePort}`

  mkdirSync(persistDir, { recursive: true, mode: 0o700 })
  writeFileSync(join(persistDir, '.a7s-e2e-owner'), `${runId}\n`, { mode: 0o600 })

  const baseEnv = {
    ...process.env,
    CI: 'true',
    CF_SEND_TELEMETRY: 'false',
    CLOUDFLARE_CF_FETCH_ENABLED: 'false',
    E2E_COMMERCE_RUN_ID: runId,
    E2E_COMMERCE_DB_ID: dbId,
    E2E_COMMERCE_PERSIST_DIR: persistDir,
    E2E_COMMERCE_ORIGIN: origin,
    E2E_COMMERCE_PORT: String(freePort),
  }
  // Never allow ambient shell Cloudflare credentials to leak into isolated local E2E runs.
  for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CF_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
    delete baseEnv[key]
  }

  // Apply real numbered migrations to the isolated persist directory before spawning workerd.
  runCfSync(
    cfCli,
    ['d1', 'migrations', 'apply', dbId, '--dir', 'commerce/migrations', '--table', 'd1_migrations', '--local', '--persist-to', persistDir],
    baseEnv,
  )
  if (existsSync('migrations')) {
    runCfSync(
      cfCli,
      ['d1', 'migrations', 'apply', dbId, '--dir', 'migrations', '--table', 'starter_rate_limit_migrations', '--local', '--persist-to', persistDir],
      baseEnv,
    )
  }

  const originLiteral = origin.replaceAll("'", "''")
  runCfSync(
    cfCli,
    [
      'd1', 'raw', dbId, '--local', '--persist-to', persistDir,
      '--sql', `INSERT OR REPLACE INTO starter_environment(slot, origin, mode) VALUES (1, '${originLiteral}', 'test')`,
    ],
    baseEnv,
  )

  const child = spawn(
    process.execPath,
    [
      cfCli, 'dev',
      '--',
      '--config', 'tests/e2e-commerce/vite.e2e.config.ts',
      '--host', '127.0.0.1',
      '--port', String(freePort),
      '--strictPort',
    ],
    {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: baseEnv,
    },
  )

  const runtimeMetaPath = join(persistDir, 'runtime.json')
  writeFileSync(runtimeMetaPath, JSON.stringify({ runId, dbId, pid: child.pid, port: freePort, origin }), { mode: 0o600 })

  child.stdout.on('data', (chunk) => process.stdout.write(chunk))
  child.stderr.on('data', (chunk) => process.stderr.write(chunk))

  let shuttingDown = false
  const shutdown = async (signal) => {
    if (shuttingDown) return
    shuttingDown = true
    await terminateTree(child, { port: freePort })
    removeOwnedPersistDir(persistDir, runId)
    process.exit(signal === 'SIGINT' || signal === 'SIGTERM' ? 0 : 1)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGHUP', () => void shutdown('SIGHUP'))
  process.on('uncaughtException', (err) => {
    process.stderr.write(`${err.stack ?? err.message}\n`)
    void shutdown('uncaughtException')
  })
  process.on('unhandledRejection', (err) => {
    process.stderr.write(`${String(err)}\n`)
    void shutdown('unhandledRejection')
  })
  process.on('exit', () => {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
      } catch {
        // Ignore if already exited.
      }
    }
  })

  child.on('exit', (code) => {
    if (!shuttingDown) {
      removeOwnedPersistDir(persistDir, runId)
      process.exit(code ?? 1)
    }
  })
}

main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.stack ?? error.message : String(error)) + '\n')
  process.exit(1)
})

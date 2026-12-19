import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'

function isPortListening(port, host = '127.0.0.1') {
  return new Promise((resolvePromise) => {
    const socket = connect({ port, host })
    const finish = (open) => {
      socket.destroy()
      resolvePromise(open)
    }
    socket.setTimeout(250)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

async function waitForPortClosed(port, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!(await isPortListening(port))) return true
    await new Promise((r) => setTimeout(r, 150))
  }
  return !(await isPortListening(port))
}

/**
 * Terminates a child process and its entire descendant tree across POSIX (process group kill)
 * and Windows (`taskkill /T /F`) with zero extra npm dependencies.
 */
export async function terminateTree(child, { port = null, gracefulMs = 4_000 } = {}) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    if (port) await waitForPortClosed(port, gracefulMs)
    return
  }

  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      return
    }
  }

  const exited = child.exitCode !== null || child.signalCode !== null
  if (!exited) {
    await Promise.race([
      once(child, 'exit').catch(() => {}),
      new Promise((r) => setTimeout(r, gracefulMs)),
    ])
  }

  if (child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already gone.
      }
    }
    await Promise.race([
      once(child, 'exit').catch(() => {}),
      new Promise((r) => setTimeout(r, 1_500)),
    ])
  }
  if (port) await waitForPortClosed(port, 2_000)
}

/**
 * Safely deletes only owner-marked E2E temp directories located directly inside `os.tmpdir()`.
 */
export function removeOwnedPersistDir(targetDir, expectedRunId = null) {
  if (!targetDir) return false
  const resolvedTarget = resolve(targetDir)
  const resolvedTmp = resolve(tmpdir())
  const base = basename(resolvedTarget)
  if (dirname(resolvedTarget) !== resolvedTmp || !base.startsWith('a7s-commerce-e2e-')) {
    return false
  }
  const markerPath = resolve(resolvedTarget, '.a7s-e2e-owner')
  if (!existsSync(markerPath)) return false
  const owner = readFileSync(markerPath, 'utf8').trim()
  if (expectedRunId && owner !== expectedRunId) return false
  if (!existsSync(resolvedTarget)) return false
  rmSync(resolvedTarget, { recursive: true, force: true })
  return true
}

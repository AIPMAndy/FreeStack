import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export function previewPort() {
  return new Promise((accept, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(error => error ? reject(error) : accept(port))
    })
  })
}

export async function startPreview(root, port, timeout = 30_000) {
  const manifest = createRequire(join(root, 'package.json')).resolve('vite/package.json')
  const cli = resolve(dirname(manifest), JSON.parse(readFileSync(manifest, 'utf8')).bin.vite)
  const url = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, [cli, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root, stdio: 'ignore', windowsHide: true,
  })
  const startup = new AbortController()
  const deadline = setTimeout(() => startup.abort(new Error('Vite preview startup timed out')), timeout)
  const closed = new Promise(accept => {
    child.on('error', error => startup.abort(error))
    child.once('close', (code, signal) => {
      startup.abort(new Error('Vite preview exited early (' + (signal ?? code) + ')'))
      accept()
    })
  })
  async function close() {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 4000)
    try { await closed } finally { clearTimeout(force) }
  }
  const { signal } = startup
  try {
    for (;;) {
      signal.throwIfAborted()
      try {
        const response = await fetch(url + '/robots.txt', { signal, redirect: 'error' })
        await response.body?.cancel()
        signal.throwIfAborted()
        if (response.ok) return { url, close }
      } catch { signal.throwIfAborted() }
      await delay(100)
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(deadline)
  }
}

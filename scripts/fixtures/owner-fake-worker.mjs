import childProcess from 'node:child_process'
import { readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

// A POSIX shell shim on PATH cannot intercept docker.exe on Windows.
const spawn = childProcess.spawnSync
childProcess.spawnSync = (command, args, options) => {
  if (command !== 'docker') return spawn(command, args, options)
  if (args[0] !== 'image' || args[1] !== 'inspect') throw new Error('Unexpected fixture Docker command')
  return { status: 0, stdout: 'linux/amd64 sha256:' + '1'.padStart(64, '0') + '\n' }
}
syncBuiltinESMExports()

globalThis.fetch = async input => {
  const url = new URL(input)
  const state = JSON.parse(readFileSync(process.env.STARTER_FAKE_STATE))
  if (url.origin !== state.origin) throw new Error('Fixture forbids external transport')
  const starter = JSON.parse(readFileSync(join(state.project, 'starter.json')))
  if (url.pathname === '/api/version') {
    return Response.json({ starter: starter.version, build: starter.source, worker: state.version, tag: state.tag })
  }
  if (url.pathname === '/api/config') {
    return Response.json({ mode: 'demo', protected: false,
      ...(state.owner ? { media: { ownerFirstRun: true, accountReady: true, units: { 'launch-assistant': 1 }, external: false } } : {}) })
  }
  if (url.pathname === '/api/media/tasks' && state.owner) return new Response(null, { status: 401 })
  throw new Error('Unexpected fixture readback')
}

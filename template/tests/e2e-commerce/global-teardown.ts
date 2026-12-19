import { join, resolve } from 'node:path'
import { cleanupManifestFile, cleanupStaleTempDirs } from './sandbox-cleanup.mjs'
import { removeOwnedPersistDir } from './stop-server.mjs'

export default async function globalTeardown() {
  const runId = process.env.E2E_COMMERCE_RUN_ID
  if (runId) {
    const manifestPath = resolve(process.cwd(), 'test-results', 'sandbox-manifests', `${runId}.jsonl`)
    await cleanupManifestFile(manifestPath).catch((err: unknown) => {
      process.stderr.write(`[e2e-teardown] sandbox cleanup warning: ${String(err)}\n`)
    })
  }
  const persistDir = process.env.E2E_COMMERCE_PERSIST_DIR
  if (persistDir && runId) {
    removeOwnedPersistDir(persistDir, runId)
  } else if (runId) {
    removeOwnedPersistDir(join('/tmp', `a7s-commerce-e2e-${runId}`), runId)
  }
  cleanupStaleTempDirs()
}

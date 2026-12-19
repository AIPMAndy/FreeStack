import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Resolves the locally installed official `cf` CLI JavaScript entrypoint without invoking a shell
 * or relying on platform-specific shims (such as `pnpm.cmd` on Windows).
 */
export function resolveCfBin(cwd = process.cwd()) {
  const directManifest = join(cwd, 'node_modules', 'cf', 'package.json')
  let manifestPath = existsSync(directManifest) ? directManifest : null
  if (!manifestPath) {
    try {
      const parentUrl = pathToFileURL(join(cwd, 'package.json')).href
      manifestPath = fileURLToPath(import.meta.resolve('cf/package.json', parentUrl))
    } catch {
      try {
        manifestPath = fileURLToPath(import.meta.resolve('cf/package.json'))
      } catch {
        return null
      }
    }
  }
  if (!manifestPath || !existsSync(manifestPath)) return null
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.cf
  if (typeof binRel !== 'string' || !binRel.trim()) return null
  const cli = resolve(dirname(manifestPath), binRel)
  if (!existsSync(cli)) return null
  return {
    cli,
    version: typeof pkg.version === 'string' ? pkg.version : 'unknown',
    manifest: manifestPath,
  }
}

export function resolveCfBinOrThrow(cwd = process.cwd()) {
  const resolved = resolveCfBin(cwd)
  if (!resolved) {
    throw new Error('Could not resolve the pinned local cf CLI. Run pnpm install first.')
  }
  return resolved
}

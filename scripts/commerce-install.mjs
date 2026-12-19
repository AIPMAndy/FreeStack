import { link, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const importLine = "import { commerceBindings } from './commerce/bindings.ts'\n"
const originalEntry = "entrypoint: './src/server.ts'"
const commerceEntry = "entrypoint: './src/commerce/entry.ts'"
const demoBinding = "DEMO_MODE: bindings.text('true'),"
const commerceOverlay = '...commerceBindings(),'
const sdk = '@waffo/pancake-ts'
const sdkVersion = '0.30.0'

export function configureCommerce(config) {
  if (config.includes(importLine) && config.includes(commerceOverlay)) return config
  if (config.includes(commerceEntry) || config.includes(commerceOverlay) ||
      config.split(originalEntry).length !== 2 || config.split(demoBinding).length !== 2) {
    throw new Error('Commerce needs a small Worker config change. See commerce/setup.md in the FreeStack source.')
  }
  return importLine + config.replace(originalEntry, commerceEntry).replace(demoBinding, demoBinding + '\n      ' + commerceOverlay)
}

export function mountCommerceNavigation(source) {
  if (source.includes('<CommerceNavigation')) return source
  const body = /<body([^<>]*)>/
  if (!body.test(source)) return source
  return "import { CommerceNavigation } from '../commerce/navigation.tsx'\n" +
    source.replace(body, '$&<CommerceNavigation />')
}

export function addCommerceDependency(manifest) {
  const value = JSON.parse(manifest)
  const existing = value.dependencies?.[sdk] ?? value.devDependencies?.[sdk]
  if (existing === sdkVersion) return manifest
  if (existing) throw new Error('Commerce needs the @waffo/pancake-ts version documented in commerce/setup.md.')
  value.dependencies = { ...value.dependencies, [sdk]: sdkVersion }
  return JSON.stringify(value, null, 2) + '\n'
}

export function addCommerceTypes(config) {
  if (/"allowImportingTsExtensions"\s*:\s*true/.test(config)) return config
  if (config.includes('"allowImportingTsExtensions"') || config.split('"noEmit": true').length !== 2) {
    throw new Error('Enable allowImportingTsExtensions in your no-emit TypeScript configuration before installing Commerce.')
  }
  return config.replace('"noEmit": true', '"allowImportingTsExtensions": true,\n    "noEmit": true')
}

export async function publishFile(destination, bytes, before) {
  const temporary = destination + '.starter-' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, bytes, { flag: 'wx' })
    if (!before) {
      await link(temporary, destination)
      return true
    }
    const current = await readFile(destination)
    if (current.equals(bytes)) return false
    if (!current.equals(before)) throw new Error('A project file changed during installation. Re-run after reviewing the edit.')
    await rename(temporary, destination)
    return true
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

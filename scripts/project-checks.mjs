const routerGenerator = '@tanstack/router-generator'
const routerGeneratorVersion = '1.169.1'
const commerceSdk = '@waffo/pancake-ts'
const commerceSdkVersion = '0.30.0'
// This pinned SDK is a leaf in pnpm's graph. Copy its resolved metadata
// without resolving or rewriting any of the project's other dependencies.
const commerceResolution = [
  '    resolution: {integrity: sha512-pIGAHMIke3GEKdzSObhOHP/l1ukN0c0OjdUdJAfxU6XTHwW0xpK6EhgAz4K7k/hs+yYV2HYOfd8Bgwmr8ASV6Q==}',
  "    engines: {node: '>=20.0.0'}",
]

export function configureProjectChecks(content, { commerce, media, marketing, sandbox } = {}) {
  const manifest = JSON.parse(content)
  const before = JSON.stringify(manifest)
  manifest.scripts ??= {}
  manifest.scripts.test ??= 'node scripts/test.mjs'
  manifest.scripts['budget:check'] ??= 'node scripts/bundle-budget.mjs'
  if (manifest.scripts.typecheck === 'tsc --noEmit') {
    manifest.scripts.typecheck = 'node scripts/generate-routes.mjs && tsc --noEmit'
    manifest.devDependencies ??= {}
    manifest.devDependencies[routerGenerator] ??= routerGeneratorVersion
  }
  if (commerce) manifest.scripts['test:commerce'] ??= 'node --test "commerce/tests/*.test.ts"'
  if (media) {
    manifest.scripts['test:media'] ??= 'node --import ./tests/media/ts-resolution.mjs --test ./tests/media/contracts.mjs ./tests/media/owner-contracts.mjs ./tests/media/runtime-hardening.mjs'
  }
  if (marketing) {
    manifest.scripts['test:marketing'] ??= 'node --import ./tests/media/ts-resolution.mjs --test ./tests/marketing/contracts.mjs ./tests/marketing/ssr-contracts.mjs'
  }
  if (sandbox) {
    manifest.scripts['test:sandbox'] ??= 'node --import ./tests/media/ts-resolution.mjs --test ./tests/sandbox/contracts.mjs'
  }
  return JSON.stringify(manifest) === before ? content : JSON.stringify(manifest, null, 2) + '\n'
}

function keyIndex(lines, key, indent, start, end) {
  const prefix = ' '.repeat(indent)
  const keys = [key, "'" + key + "'", '"' + key + '"']
  for (let index = start; index < end; index++) {
    if (keys.some(spelling => lines[index].startsWith(prefix + spelling + ':'))) return index
  }
  return -1
}

function mapping(lines, key, indent, start = 0, end = lines.length) {
  const index = keyIndex(lines, key, indent, start, end)
  if (index < 0 || !lines[index].trimEnd().endsWith(':')) {
    throw new Error(`Expected the ${key} mapping in the pnpm v9 lockfile.`)
  }
  let stop = index + 1
  while (stop < end) {
    const line = lines[stop]
    if (line.trim() && !line.trimStart().startsWith('#') && line.search(/\S/) <= indent) break
    stop++
  }
  return { start: index + 1, end: stop }
}

function addImporter(lines, section, name, version) {
  const importers = mapping(lines, 'importers', 0)
  const importer = mapping(lines, '.', 2, importers.start, importers.end)
  const deps = mapping(lines, section, 4, importer.start, importer.end)
  const entry = keyIndex(lines, name, 6, deps.start, deps.end)
  if (entry >= 0) {
    const pin = line => line?.trim().split(': ').at(-1)?.replace(/^['"]|['"]$/g, '')
    if (pin(lines[entry + 1]) !== version || pin(lines[entry + 2]) !== version) {
      throw new Error(`Expected ${name}@${version} in the pnpm importer.`)
    }
    return
  }
  lines.splice(deps.start, 0, `      '${name}':`, `        specifier: ${version}`, `        version: ${version}`)
}

export function syncModuleLock(content, manifest, { commerce }) {
  if (!/^lockfileVersion:\s*['"]?9\.0['"]?\s*$/m.test(content)) {
    throw new Error('FreeStack module installation requires a pnpm v9 lockfile.')
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.split(eol)

  if (manifest.devDependencies?.[routerGenerator] === routerGeneratorVersion) {
    const key = routerGenerator + '@' + routerGeneratorVersion
    const snapshots = mapping(lines, 'snapshots', 0)
    if (keyIndex(lines, key, 2, snapshots.start, snapshots.end) < 0) {
      throw new Error('The standalone route generator must match the version already pinned by TanStack Start.')
    }
    addImporter(lines, 'devDependencies', routerGenerator, routerGeneratorVersion)
  }

  if (commerce) {
    const section = manifest.dependencies?.[commerceSdk] ? 'dependencies' : 'devDependencies'
    if (manifest[section]?.[commerceSdk] !== commerceSdkVersion) throw new Error('Unexpected Commerce SDK version.')
    addImporter(lines, section, commerceSdk, commerceSdkVersion)

    const key = commerceSdk + '@' + commerceSdkVersion
    const packages = mapping(lines, 'packages', 0)
    if (keyIndex(lines, key, 2, packages.start, packages.end) < 0) {
      lines.splice(packages.start, 0, '', "  '" + key + "':", ...commerceResolution)
    }
    const snapshots = mapping(lines, 'snapshots', 0)
    if (keyIndex(lines, key, 2, snapshots.start, snapshots.end) < 0) {
      lines.splice(snapshots.start, 0, '', "  '" + key + "': {}")
    }
  }
  return lines.join(eol)
}

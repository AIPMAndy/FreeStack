const entrypoints = {
  starter: './src/server.ts',
  media: './src/media/entry.ts',
  commerce: './src/commerce/entry.ts',
  both: './src/starter-combined.ts',
}

export const combinedFile = 'src/starter-combined.ts'
export const combinedEntry = `import { withCommerce } from './commerce/entry'
import mediaWorker from './media/entry'

export { MediaRenderer } from './media/entry'

export default withCommerce(mediaWorker)
`

const entry = /^(\s*entrypoint:\s*)(['"])(\.\/src\/(?:server|media\/entry|commerce\/entry|starter-combined)\.ts)\2(?=\s*,)/gm

function setEntrypoint(config, path) {
  if ([...config.matchAll(entry)].length !== 1) {
    throw new Error('The custom Worker entrypoint requires manual composition. See media/setup.md.')
  }
  return config.replace(entry, (_whole, prefix, quote) => prefix + quote + path + quote)
}

function withMediaBindings(config) {
  if (config.includes('mediaCloudflare(')) return config
  const definition = 'export default defineConfig({'
  const environment = '    env: {'
  const demo = "      DEMO_MODE: bindings.text('true'),"
  if ([definition, environment, demo].some(needle => config.split(needle).length !== 2) ||
      /^\s*(containers|triggers|exports)\s*:/m.test(config)) {
    throw new Error('Add the media bindings to the custom Worker configuration. See media/setup.md.')
  }
  const setup = "import { mediaCloudflare, type MediaSiteSettings } from './media/config.ts'\n"
  return setup + config
    .replace(definition, "const media = mediaCloudflare((site as { media?: MediaSiteSettings }).media, starter.name, site.testProtection)\n\n" +
      definition + '\n  containers: media.containers,')
    .replace(environment, '    triggers: media.triggers,\n    exports: media.exports,\n' + environment + '\n      ...media.env,')
    .replace(demo, demo + "\n      ...(media.enabled ? { DEMO_MODE: bindings.text('false') } : {}),")
}

export function configureModules(config, { media, commerce }, configureCommerce) {
  const target = media && commerce ? entrypoints.both : media ? entrypoints.media : entrypoints.commerce
  if (!media && !commerce) return config
  if (commerce && configureCommerce) {
    const bridge = config.includes('...commerceBindings(),') ? entrypoints.commerce : entrypoints.starter
    config = configureCommerce(setEntrypoint(config, bridge))
  }
  return setEntrypoint(media ? withMediaBindings(config) : config, target)
}

export function configureMediaTypes(config) {
  if (/"allowImportingTsExtensions"\s*:\s*true/.test(config)) return config
  if (config.includes('"allowImportingTsExtensions"') || config.split('"noEmit": true').length !== 2) {
    throw new Error('Enable allowImportingTsExtensions in the no-emit TypeScript configuration. See media/setup.md.')
  }
  return config.replace('"noEmit": true', '"allowImportingTsExtensions": true,\n    "noEmit": true')
}

export async function replaceProjectFile(path, next, previous) {
  const { readFile, rename, unlink, writeFile } = await import('node:fs/promises')
  const temp = path + '.starter-' + crypto.randomUUID() + '.tmp'
  try {
    await writeFile(temp, next, { flag: 'wx' })
    if (!(await readFile(path)).equals(previous)) throw new Error('The Worker configuration changed during installation. Re-run after checking the edit.')
    await rename(temp, path)
  } finally {
    await unlink(temp).catch(() => {})
  }
}

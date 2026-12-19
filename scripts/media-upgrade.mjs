import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'

// Match each published file independently. A project can retain media from several
// releases even after upgrading its base. Never transplant a newer provider or store.
const migrations = {
  'src/media/contracts.ts': {
    hashes: [
      'ee144185f64eaa9ce0759159c87972877074716c16ee4c030df5fa20f07f0936', // v1.0.2–4
      '914b7678f8c1eeedebfe59ab61e735452ff232c918d8fa5655e282c1b28ff4dc', // v1.0.5–v1.2.0
    ],
    edit: source => source.replace(
      '  constructor(public code: string, public status: number) { super(code) }',
      `  code: string
  status: number

  constructor(code: string, status: number) {
    super(code)
    this.code = code
    this.status = status
  }`,
    ),
  },
  'src/media/renderer.ts': {
    hashes: ['c5a6776a467e9abc6c9ea356dc5b28d04790f5911358f6fed4329f3b7c929b89'], // v1.0.2–v1.2.0
    edit: source => source
      .replace('  private busy = false', '  private state: RendererState\n  private busy = false')
      .replace('  constructor(private state: RendererState, env: unknown) { super(state, env) }',
        `  constructor(state: RendererState, env: unknown) {
    super(state, env)
    this.state = state
  }`),
  },
  'src/media/service.ts': {
    hashes: [
      'a751507662fdb056b92784520f1471db10b2203779424c3ade947a01b04a7dff', // v1.0.2–4
      'b3cd424ee04b08aab41724b896e1b5c12b594253c6ab5786b0bddfaf9831fd62', // v1.0.5–v1.1.4
      '9b49de761b41d7a57f8fc5e70052d80044e50c64a5397f1df0fecd30e863efb1', // v1.2.0
    ],
    edit: source => source
      .replace('export class MediaService {', `export class MediaService {
  private env: MediaEnv
  private commerce: Commerce
  private now: () => number`)
      .replace('constructor(private env: MediaEnv, private commerce: Commerce,', 'constructor(env: MediaEnv, commerce: Commerce,')
      .replace('private now = Date.now, providerOptions?: ProvidersOptions) {',
        `now: () => number = Date.now, providerOptions?: ProvidersOptions) {
    this.env = env
    this.commerce = commerce
    this.now = now`),
  },
  'src/media/store.ts': {
    // v1.2.0 already declares the field explicitly.
    hashes: [
      'b3e245182c36e38a0dbff68b6a6af783030504fd6be4bd212757f38ca1aba3dd', // v1.0.2–4
      '18c1308e3b7a8cacdf6825c0ea604fbee99c171872d9c67afa79ea072c76c463', // v1.0.5–v1.1.4
    ],
    edit: source => source.replace('  constructor(private db: D1) {}', `  private db: D1

  constructor(db: D1) {
    this.db = db
  }`),
  },
}

export async function planMediaTestUpgrade({ target, outputs, replacements, checkPath, upgrades, conflicts }) {
  // A missing manifest restores both core and media, even without a media marker.
  // For an existing manifest, only act when this plan adds a missing media command.
  const previous = replacements.get('package.json')
  if (previous && (JSON.parse(previous).scripts?.['test:media'] != null ||
    !JSON.parse(outputs.get('package.json')).scripts?.['test:media'])) return

  for (const [path, output] of outputs) {
    if (!path.startsWith('src/media/') || !path.endsWith('.ts') || path.endsWith('.d.ts')) continue
    await checkPath(target, path)
    const existing = await readFile(join(target, path)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    const retained = existing && !replacements.has(path)
    const migration = migrations[path]
    const stock = retained && migration?.hashes.includes(createHash('sha256').update(existing).digest('hex'))
    const source = (retained ? existing : output).toString('utf8')
    const next = stock ? migration.edit(source) : source
    try {
      stripTypeScriptTypes(next, { mode: 'strip' })
    } catch (error) {
      conflicts.push({
        path,
        missing: ['strip-only TypeScript'],
        guidance: `${error.message} Before restoring the default tests, replace constructor parameter properties with explicit fields and assignments and remove any other syntax requiring transformation. Keep your custom logic and retry --plan.`,
      })
      continue
    }
    if (stock) {
      outputs.set(path, Buffer.from(next))
      replacements.set(path, existing)
      upgrades.push(path)
    }
  }
}

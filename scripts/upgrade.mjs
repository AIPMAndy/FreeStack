import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { checkCommerceMigrationPairing, planSharedBaseUpgrades } from './base-upgrade.mjs'
import { combinedEntry, combinedFile, configureMediaTypes, configureModules } from './media-install.mjs'
import { configureProjectChecks, syncModuleLock } from './project-checks.mjs'
import { compareSemver, parseSemver } from './release/semver.mjs'

const DEFAULT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const SUPPORTED_GENERATORS = new Set(['freestack', 'a7s-builder', 'a7s-starter'])
const ALLOWED_DOT_DIRS = new Set(['.github', '.agents', '.claude'])
const RENDER_ONLY_FILES = new Set([
  'media/render.py',
  'media/Dockerfile',
  'media/.dockerignore',
  'tests/media/render_test.py',
])
const USER_OWNED_PATHS = new Set([
  'site.config.json',
  'DESIGN.md',
  'src/styles/design-tokens.css',
  'src/routes/index.tsx',
  'README.md',
  'README.zh-CN.md',
  'LICENSE',
])
const CREATE_IF_MISSING_USER_OWNED = new Set(['src/styles/design-tokens.css'])
const USER_OWNED_PREFIXES = ['public/sample/', 'app-migrations/', 'src/routes/app/']

async function safeLstat(filePath) {
  try {
    return await lstat(filePath)
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

async function checkPath(target, relativePath) {
  let cursor = target
  for (const part of relativePath.split('/')) {
    cursor = join(cursor, part)
    const item = await safeLstat(cursor)
    if (item?.isSymbolicLink()) throw new Error(`Refusing symbolic link: ${relativePath}`)
  }
}

async function filesUnder(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (
      entry.isDirectory() &&
      ((entry.name.startsWith('.') && !ALLOWED_DOT_DIRS.has(entry.name)) ||
        ['node_modules', 'dist', 'test-results', 'playwright-report', '__pycache__'].includes(entry.name))
    ) {
      continue
    }
    if (
      entry.name === '.DS_Store' ||
      (entry.name.startsWith('.dev.vars') && entry.name !== '.dev.vars.example') ||
      entry.name.startsWith('.env') ||
      entry.name.endsWith('.secrets.json')
    ) {
      continue
    }
    const relative = posix.join(prefix, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await filesUnder(join(directory, entry.name), relative)))
    } else if (entry.isFile()) {
      files.push(relative)
    }
  }
  return files.sort()
}

function currentBuilderRevision(repoRoot) {
  try {
    return execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return 'archive'
  }
}

const KNOWN_RELEASE_COMMITS = {
  '1.0.5': 'a730565',
  '1.0.6': '028afaf',
  '1.0.7': 'c01e6bc',
  '1.0.8': 'd0f5599',
  '1.0.9': '68d4c0c',
  '1.0.10': 'c621793',
  '1.0.11': 'aa6c11a',
  '1.0.12': 'abbdcee',
  '1.1.0': 'f9f4842',
  '1.1.1': '8fe5490',
  '1.1.2': '8069fc8',
  '1.1.3': 'a4aa4dc',
  '1.1.4': 'b4df3da',
  '1.2.0': 'fc3a397',
}

function resolveHistoricalCommit(repoRoot, starterMeta, fromVersion) {
  const candidates = []
  if (typeof starterMeta?.source === 'string' && /^[0-9a-f]{7,40}$/i.test(starterMeta.source.trim())) {
    candidates.push(starterMeta.source.trim())
  }
  if (fromVersion && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(fromVersion)) {
    candidates.push(`v${fromVersion}`)
    if (Object.hasOwn(KNOWN_RELEASE_COMMITS, fromVersion)) {
      candidates.push(KNOWN_RELEASE_COMMITS[fromVersion])
    }
  }
  for (const ref of candidates) {
    try {
      const sha = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (sha) return sha
    } catch {
      // Try next historical ref candidate.
    }
  }
  return null
}

function buildHistoricalRepoPathMap(repoRoot, baseCommit, installedModules) {
  const pathMap = new Map()
  if (!baseCommit) return pathMap
  let entries = []
  try {
    const out = execFileSync('git', ['-C', repoRoot, 'ls-tree', '-r', '--name-only', baseCommit], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
    })
    entries = out.split('\n').filter(Boolean)
  } catch {
    return pathMap
  }
  const treeSet = new Set(entries)
  const addPrefix = prefix => {
    for (const full of treeSet) {
      if (full.startsWith(prefix)) {
        pathMap.set(full.slice(prefix.length), full)
      }
    }
  }
  addPrefix('template/')
  if (installedModules.includes('commerce')) addPrefix('modules/commerce/')
  if (installedModules.includes('marketing')) addPrefix('modules/marketing/')
  if (installedModules.includes('sandbox')) addPrefix('modules/sandbox/')
  return pathMap
}

function readHistoricalGitFile(repoRoot, baseCommit, repoPath) {
  try {
    return execFileSync('git', ['-C', repoRoot, 'show', `${baseCommit}:${repoPath}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
    })
  } catch {
    return null
  }
}

function normalizedBytesEqual(a, b) {
  if (a.equals(b)) return true
  return a.toString('utf8').replace(/\r\n?/g, '\n') === b.toString('utf8').replace(/\r\n?/g, '\n')
}

function isUserOwnedPath(relativePath) {
  if (USER_OWNED_PATHS.has(relativePath)) return true
  return USER_OWNED_PREFIXES.some(prefix => relativePath.startsWith(prefix))
}

/**
 * Parses `UPGRADING.md` headings and extracts entries strictly newer than `fromVersion`
 * up to `toVersion`, ordered oldest-to-newest so an agent can apply them sequentially.
 */
export function selectUpgradingEntries(upgradingMarkdown, fromVersion, toVersion) {
  const from = parseSemver(fromVersion, { allowPrerelease: true })
  const to = parseSemver(toVersion, { allowPrerelease: true })
  const normalized = upgradingMarkdown.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')

  const sections = []
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^##\s+(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\s+[–-]\s+(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?))?\s*$/)
    if (!match) continue
    const startTag = match[1]
    const endTag = match[2] ?? match[1]
    sections.push({
      heading: lines[i].slice(3).trim(),
      upperVersion: parseSemver(endTag, { allowPrerelease: true }),
      lowerVersion: parseSemver(startTag, { allowPrerelease: true }),
      lineIndex: i,
    })
  }

  const matched = []
  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i]
    if (compareSemver(sec.upperVersion, from) <= 0) continue
    if (compareSemver(sec.lowerVersion, to) > 0) continue
    const endLine = i + 1 < sections.length ? sections[i + 1].lineIndex : lines.length
    const body = lines.slice(sec.lineIndex + 1, endLine).join('\n').trim()
    matched.push({
      heading: sec.heading,
      version: sec.upperVersion.version,
      summary: body.split('\n').find(line => line.startsWith('- **Action required**:')) ?? '',
      body,
    })
  }

  // Return oldest-to-newest for sequential execution.
  return matched.sort((a, b) => compareSemver(a.version, b.version))
}

async function detectInstalledModules(target) {
  const installed = new Set()
  const dir = join(target, 'src', 'features', 'installed')
  const stat = await safeLstat(dir)
  if (stat?.isDirectory()) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.ts')) {
        installed.add(entry.name.slice(0, -3))
      }
    }
  }
  await checkPath(target, 'src/commerce/entry.ts')
  if ((await safeLstat(join(target, 'src', 'commerce', 'entry.ts')))?.isFile()) {
    installed.add('commerce')
  }
  return [...installed].sort()
}

/**
 * Mirrors `scripts/create.mjs` output composition for the target project's installed modules
 * so an unmodified freshly generated project produces 0 false-positive autoUpgrade/needsAgentMerge items.
 */
async function buildExpectedOutputs({ repoRoot, projectName, installedModules }) {
  const withCommerce = installedModules.includes('commerce')
  const withMarketing = installedModules.includes('marketing')
  const withMedia = installedModules.includes('media')
  const withSandbox = installedModules.includes('sandbox')
  const withLaunch = installedModules.includes('launch-assistant')

  const templateDir = join(repoRoot, 'template')
  const commerceE2eScripts = ['test:e2e:commerce', 'test:e2e:commerce:mock', 'test:e2e:commerce:sandbox', 'test:e2e:commerce:cleanup']
  const outputs = new Map()
  for (const relative of await filesUnder(templateDir)) {
    if (['starter.json', 'src/starter-meta.ts', 'media/route.tsx.template'].includes(relative)) continue
    if (!withCommerce && (relative === 'playwright.commerce.config.ts' || relative.startsWith('tests/e2e-commerce/'))) continue
    if (relative.startsWith('src/features/installed/') || relative.startsWith('public/sample/')) continue
    if (RENDER_ONLY_FILES.has(relative) && !(withMedia && withLaunch)) continue

    const input = await readFile(join(templateDir, relative))
    if (relative === 'package.json') {
      const value = JSON.parse(input.toString('utf8'))
      if (projectName) value.name = projectName
      if (!withCommerce && value.scripts) {
        for (const scriptKey of commerceE2eScripts) delete value.scripts[scriptKey]
      }
      outputs.set(relative, Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8'))
    } else {
      outputs.set(relative, input)
    }
  }

  const commerceInstaller = withCommerce ? await import('./commerce-install.mjs') : null

  const moduleSources = [
    [withCommerce, join(repoRoot, 'modules', 'commerce')],
    [withMarketing, join(repoRoot, 'modules', 'marketing')],
    [withSandbox, join(repoRoot, 'modules', 'sandbox')],
  ]
  for (const [enabled, modDir] of moduleSources) {
    if (!enabled) continue
    const stat = await safeLstat(modDir)
    if (!stat?.isDirectory()) continue
    for (const relative of await filesUnder(modDir)) {
      outputs.set(relative, await readFile(join(modDir, relative)))
    }
  }

  if (withCommerce && commerceInstaller) {
    outputs.set(
      'package.json',
      Buffer.from(
        configureProjectChecks(commerceInstaller.addCommerceDependency(outputs.get('package.json').toString('utf8')), {
          commerce: true,
          media: withMedia,
          marketing: withMarketing,
          sandbox: withSandbox,
        }),
        'utf8',
      ),
    )
    outputs.set(
      'tsconfig.json',
      Buffer.from(commerceInstaller.addCommerceTypes(outputs.get('tsconfig.json').toString('utf8')), 'utf8'),
    )
    outputs.set(
      'src/routes/__root.tsx',
      Buffer.from(commerceInstaller.mountCommerceNavigation(outputs.get('src/routes/__root.tsx').toString('utf8')), 'utf8'),
    )
  } else if (withMedia || withMarketing || withSandbox) {
    outputs.set(
      'package.json',
      Buffer.from(
        configureProjectChecks(outputs.get('package.json').toString('utf8'), {
          commerce: false,
          media: withMedia,
          marketing: withMarketing,
          sandbox: withSandbox,
        }),
        'utf8',
      ),
    )
    if (withMedia) {
      outputs.set(
        'tsconfig.json',
        Buffer.from(configureMediaTypes(outputs.get('tsconfig.json').toString('utf8')), 'utf8'),
      )
    }
  }

  if (withCommerce || withMedia) {
    const manifest = JSON.parse(outputs.get('package.json').toString('utf8'))
    outputs.set(
      'pnpm-lock.yaml',
      Buffer.from(syncModuleLock(outputs.get('pnpm-lock.yaml').toString('utf8'), manifest, { commerce: withCommerce }), 'utf8'),
    )
    outputs.set(
      'cloudflare.config.ts',
      Buffer.from(
        configureModules(
          outputs.get('cloudflare.config.ts').toString('utf8'),
          { media: withMedia, commerce: withCommerce },
          commerceInstaller?.configureCommerce,
        ),
        'utf8',
      ),
    )
  }

  if (withMedia) {
    outputs.set('src/routes/media.tsx', await readFile(join(templateDir, 'media/route.tsx.template')))
  }
  if (withMedia && withCommerce) {
    outputs.set(combinedFile, Buffer.from(combinedEntry, 'utf8'))
  }

  return outputs
}

export async function planStarterUpgrade({ target: targetArg, repoRoot = DEFAULT_ROOT, toVersion: toVersionOverride }) {
  if (!targetArg) {
    throw new Error('Set --target to a previously generated FreeStack project directory.')
  }
  const target = resolve(targetArg)
  const targetStat = await safeLstat(target)
  if (!targetStat?.isDirectory() || targetStat.isSymbolicLink()) {
    throw new Error('Target must be an existing project directory.')
  }

  await checkPath(target, 'starter.json')
  const markerStat = await safeLstat(join(target, 'starter.json'))
  if (!markerStat?.isFile()) {
    throw new Error('Missing starter.json. Only projects generated by FreeStack can be planned with upgrade:starter.')
  }
  const starterMeta = JSON.parse(await readFile(join(target, 'starter.json'), 'utf8'))
  if (!SUPPORTED_GENERATORS.has(starterMeta?.generator)) {
    throw new Error(`Unsupported generator "${starterMeta?.generator ?? 'unknown'}" in starter.json.`)
  }

  const builderVersion = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')).version
  const fromVersion = String(starterMeta.version || '1.0.0')
  const toVersion = toVersionOverride
    ? parseSemver(String(toVersionOverride).trim().replace(/^v/, '')).version
    : parseSemver(builderVersion).version
  if (compareSemver(toVersion, fromVersion) < 0) {
    throw new Error(`Target version (${toVersion}) cannot be older than project version (${fromVersion}).`)
  }
  const installedModules = await detectInstalledModules(target)
  const withCommerce = installedModules.includes('commerce')
  const withMarketing = installedModules.includes('marketing')
  const withMedia = installedModules.includes('media')

  const outputs = await buildExpectedOutputs({
    repoRoot,
    projectName: starterMeta.name,
    installedModules,
  })

  const replacements = new Map()
  const basePlan = await planSharedBaseUpgrades({
    target,
    outputs,
    replacements,
    features: {
      withMarketing,
      withCommerce,
      withMedia,
      addingMarketing: false,
    },
    checkPath,
  })

  const conflicts = [...basePlan.conflicts]
  if (withCommerce) {
    const pairingConflicts = await checkCommerceMigrationPairing({
      target,
      outputs,
      replacements,
      checkPath,
      allowHistoricalReleaseSet: true,
    })
    conflicts.push(...pairingConflicts)
  }

  const autoUpgradeSet = new Set(basePlan.upgrades)
  const newFilesSet = new Set()
  const userOwned = []
  const needsAgentMerge = []
  const notes = [...basePlan.notes]
  const baseCommit = resolveHistoricalCommit(repoRoot, starterMeta, fromVersion)
  const historicalRepoPaths = buildHistoricalRepoPathMap(repoRoot, baseCommit, installedModules)

  for (const [relative, expectedBytes] of outputs.entries()) {
    await checkPath(target, relative)
    const stat = await safeLstat(join(target, relative))
    if (!stat) {
      if (!isUserOwnedPath(relative) || CREATE_IF_MISSING_USER_OWNED.has(relative)) {
        autoUpgradeSet.add(relative)
        newFilesSet.add(relative)
      }
      continue
    }
    if (!stat.isFile()) continue

    if (isUserOwnedPath(relative)) {
      userOwned.push(relative)
      continue
    }

    const currentBytes = await readFile(join(target, relative))
    if (currentBytes.equals(expectedBytes)) continue
    if (autoUpgradeSet.has(relative)) continue

    // If the on-disk file matches the exact unmodified upstream bytes from the project's prior release,
    // classify it for safe fast-forward upgrade rather than manual merge.
    const historicalRepoPath = historicalRepoPaths.get(relative)
    if (baseCommit && historicalRepoPath && !['package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'cloudflare.config.ts'].includes(relative)) {
      const historicalBytes = readHistoricalGitFile(repoRoot, baseCommit, historicalRepoPath)
      if (historicalBytes && normalizedBytesEqual(currentBytes, historicalBytes)) {
        autoUpgradeSet.add(relative)
        continue
      }
    }

    needsAgentMerge.push(relative)
  }

  // Brand-new files (including new numbered SQL migrations) are pure additions:
  // they never overwrite existing files, so classify them in `newFiles` and
  // `autoUpgrade` while keeping previously released migrations untouched.
  for (const file of [...newFilesSet]) {
    if (file.startsWith('commerce/migrations/') && file.endsWith('.sql')) {
      autoUpgradeSet.add(file)
    }
  }
  const newFiles = [...newFilesSet].sort()
  const migrationsToApply = newFiles.filter(
    file => file.startsWith('commerce/migrations/') && /^\d+_.+\.sql$/.test(file.slice('commerce/migrations/'.length)),
  )
  if (migrationsToApply.length > 0) {
    notes.push(
      `New SQL migrations (${migrationsToApply.join(', ')}) are classified in newFiles and autoUpgrade as pure additions. ` +
        'Apply them in ascending filename order together with the matching src/commerce/* runtime in the same release window, ' +
        'and never edit or rewrite previously released migrations.',
    )
  }

  let upgradingEntries = []
  try {
    const upgradingMd = await readFile(join(repoRoot, 'UPGRADING.md'), 'utf8')
    upgradingEntries = selectUpgradingEntries(upgradingMd, fromVersion, toVersion)
  } catch {
    upgradingEntries = []
  }

  const hasFontBinaries = [...autoUpgradeSet, ...needsAgentMerge].some(file => file.endsWith('.woff2'))
  if (hasFontBinaries) {
    notes.push(
      'Binary font assets (*.woff2): copy them byte-for-byte from the builder checkout with cp or copyFileSync (never edit or merge them as text), together with src/assets/fonts/LICENSES/ under src/assets/fonts/.',
    )
  }

  const nextSource = currentBuilderRevision(repoRoot)
  const starterJsonPatch = {
    ...(typeof starterMeta.generator === 'string' ? { generator: starterMeta.generator } : {}),
    version: toVersion,
    ...(typeof starterMeta.name === 'string' ? { name: starterMeta.name } : {}),
    source: nextSource,
  }

  return {
    project: starterMeta.name,
    fromVersion,
    toVersion,
    installedModules,
    autoUpgrade: [...autoUpgradeSet].sort(),
    newFiles,
    migrationsToApply,
    userOwned: userOwned.sort(),
    needsAgentMerge: needsAgentMerge.sort(),
    starterMetaPatch: {
      version: toVersion,
      previousVersion: fromVersion,
      starterJson: starterJsonPatch,
      starterMetaTsVersion: toVersion,
      starterMetaTs: 'export const starter = ' + JSON.stringify(starterJsonPatch, null, 2) + '\n',
    },
    conflicts,
    notes,
    upgradingEntries: upgradingEntries.map(entry => ({
      heading: entry.heading,
      version: entry.version,
      summary: entry.summary,
    })),
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      to: { type: 'string' },
      plan: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'Usage: pnpm upgrade:starter --target <project-dir> [--to <version>] --plan',
        '',
        'Inspects starter.json, installed modules, base-upgrade contracts, Commerce migration triad',
        'pairing, and UPGRADING.md entries to classify autoUpgrade / userOwned / needsAgentMerge files.',
      ].join('\n') + '\n',
    )
    return
  }

  if (!values.plan) {
    throw new Error('Pass --plan to inspect the three-way upgrade classification and UPGRADING.md steps before modifying files.')
  }

  const report = await planStarterUpgrade({ target: values.target, toVersion: values.to })
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  if (report.conflicts.length > 0) {
    process.exitCode = 1
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
    process.exitCode = 1
  })
}

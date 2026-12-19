import { execFileSync } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { computeNextVersion, loadChangesets } from './changeset.mjs'
import {
  DEFAULT_REPO_URL,
  getLatestChangelogVersion,
  prependReleaseToChangelog,
  prependReleaseToUpgrading,
  renderUpgradingSection,
  renderVersionSection,
} from './changelog.mjs'
import { compareCoreSemver, compareSemver, parseSemver } from './semver.mjs'
import {
  RELEASE_BACKUP_DIR,
  VERSION_FILES,
  applyAtomicFileWrites,
  planVersionTargetWrites,
  verifyVersionTargets,
} from './versions.mjs'

const DEFAULT_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const GUARDED_GIT_PATHS = Object.freeze(['CHANGELOG.md', 'UPGRADING.md', ...VERSION_FILES, '.changesets'])

function utcToday() {
  return new Date().toISOString().slice(0, 10)
}

async function readOptionalFile(filePath) {
  try {
    return { existed: true, content: await readFile(filePath, 'utf8') }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { existed: false, content: '' }
    throw error
  }
}

/**
 * Strictly verifies that `repoRoot` is a git repository root and that the 6 release target files
 * plus `.changesets/` have no uncommitted changes. Fails closed if `git` cannot be executed,
 * `repoRoot` is not a git repository root, or git status output cannot be parsed.
 */
export async function assertCleanReleaseWorktree(repoRoot) {
  let topLevel
  try {
    topLevel = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (error) {
    const reason = error?.code === 'ENOENT'
      ? 'git executable was not found in PATH'
      : (error?.stderr?.toString().trim() || error?.message || 'git rev-parse failed')
    throw new Error(
      `Refusing to run release:prepare because git worktree status could not be verified (${reason}). Ensure git is installed and run from the repository root, or use --dry-run to preview without writing.`,
    )
  }

  if (!topLevel) {
    throw new Error(
      'Refusing to run release:prepare because git returned an empty repository root path. Run from a git repository root or use --dry-run to preview.',
    )
  }

  let realTop
  let realRoot
  try {
    ;[realTop, realRoot] = await Promise.all([realpath(topLevel), realpath(repoRoot)])
  } catch (error) {
    throw new Error(
      `Refusing to run release:prepare because repository root could not be resolved (${error.message}).`,
    )
  }
  if (realTop !== realRoot) {
    throw new Error(
      `Refusing to run release:prepare outside a git repository root (git toplevel is "${realTop}", target root is "${realRoot}"). Run from the repository root or use --dry-run to preview.`,
    )
  }

  let statusOutput
  try {
    statusOutput = execFileSync(
      'git',
      ['-C', repoRoot, 'status', '--porcelain', '--untracked-files=all', '--', ...GUARDED_GIT_PATHS],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
  } catch (error) {
    const reason = error?.stderr?.toString().trim() || error?.message || 'git status failed'
    throw new Error(
      `Refusing to run release:prepare because git status failed (${reason}). Ensure git is working and try again, or use --dry-run to preview.`,
    )
  }

  if (typeof statusOutput !== 'string') {
    throw new Error('Refusing to run release:prepare because git status produced unparseable output.')
  }

  const lines = statusOutput
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(Boolean)

  for (const line of lines) {
    if (line.length < 4 || line[2] !== ' ') {
      throw new Error(
        `Refusing to run release:prepare because git status output could not be parsed: "${line}".`,
      )
    }
  }

  const dirtyLines = lines.filter(
    line => !line.includes(`${RELEASE_BACKUP_DIR}/`) && !line.endsWith(RELEASE_BACKUP_DIR),
  )

  if (dirtyLines.length > 0) {
    throw new Error(
      [
        'Refusing to run release:prepare with uncommitted changes in release targets or .changesets/.',
        'Commit or stash these changes first so any unexpected failure can be recovered cleanly with git checkout:',
        ...dirtyLines.map(line => `  ${line}`),
      ].join('\n'),
    )
  }
}

/**
 * Prepares a release from `.changesets/*.md`:
 * - Requires clean git status for the 6 target files and `.changesets/` unless `dryRun` is set.
 * - Computes minimum required version from changeset bumps and enforces it against `--version`.
 * - Supports valid SemVer 2.0.0 §9 prerelease versions (for example `1.0.3-rc.1` or `2.0.0-rc.1`).
 * - Commits file swaps and changeset removal in one atomic transaction with explicit commit-point
 *   and rollback semantics.
 */
export async function prepareRelease({
  repoRoot = DEFAULT_ROOT,
  dryRun = false,
  versionOverride = null,
  date = utcToday(),
  repoUrl = DEFAULT_REPO_URL,
  writeFn,
  renameFn,
  unlinkFn,
  rollbackWriteFn,
  rollbackRenameFn,
} = {}) {
  const rootDir = resolve(repoRoot)
  const changesetsDir = join(rootDir, '.changesets')
  const changelogPath = join(rootDir, 'CHANGELOG.md')

  if (!dryRun) {
    await assertCleanReleaseWorktree(rootDir)
  }

  const changesets = await loadChangesets(changesetsDir)
  if (changesets.length === 0) {
    throw new Error(
      'No pending changesets found in .changesets/. Add a .changesets/<slug>.md card before running release:prepare.',
    )
  }

  const { version: currentVersion } = await verifyVersionTargets(rootDir)
  const minRequiredVersion = computeNextVersion(currentVersion, changesets)

  let nextVersion = minRequiredVersion
  if (versionOverride !== null && versionOverride !== undefined) {
    const override = parseSemver(versionOverride, { allowPrerelease: true })
    if (compareSemver(override, currentVersion) <= 0) {
      throw new Error(
        `Next version (${override.version}) must be greater than current version (${currentVersion}).`,
      )
    }
    if (compareCoreSemver(override, minRequiredVersion) < 0) {
      throw new Error(
        `Override version (${override.version}) does not satisfy the minimum version required by pending changesets (${minRequiredVersion}).`,
      )
    }
    nextVersion = override.version
  }

  const changelogState = await readOptionalFile(changelogPath)
  const latestRecorded = changelogState.content ? getLatestChangelogVersion(changelogState.content) : null
  const previousVersion = latestRecorded ? latestRecorded.version : currentVersion

  const section = renderVersionSection({
    version: nextVersion,
    previousVersion,
    date,
    changesets,
    repoUrl,
  })
  const updatedChangelog = prependReleaseToChangelog(changelogState.content, section, nextVersion)
  const upgradingPath = join(rootDir, 'UPGRADING.md')
  const upgradingSection = renderUpgradingSection({ version: nextVersion, date, changesets })
  const upgradingWrite = []
  if (upgradingSection) {
    const upgradingState = await readOptionalFile(upgradingPath)
    const updatedUpgrading = prependReleaseToUpgrading(upgradingState.content, upgradingSection, nextVersion)
    upgradingWrite.push(
      Object.freeze({
        relativePath: 'UPGRADING.md',
        absolutePath: upgradingPath,
        existed: upgradingState.existed,
        original: upgradingState.content,
        nextContent: updatedUpgrading,
      }),
    )
  }
  const versionWritePlan = await planVersionTargetWrites(rootDir, nextVersion)

  const writes = [
    Object.freeze({
      relativePath: 'CHANGELOG.md',
      absolutePath: changelogPath,
      existed: changelogState.existed,
      original: changelogState.content,
      nextContent: updatedChangelog,
    }),
    ...upgradingWrite,
    ...versionWritePlan.operations,
  ]
  const deletes = changesets.map(card => Object.freeze({
    relativePath: `.changesets/${card.id}`,
    absolutePath: card.filePath,
  }))

  let warnings = Object.freeze([])
  let leftoverPaths = Object.freeze([])

  if (!dryRun) {
    const ioOptions = { repoRoot: rootDir }
    if (writeFn) ioOptions.writeFn = writeFn
    if (renameFn) ioOptions.renameFn = renameFn
    if (unlinkFn) ioOptions.unlinkFn = unlinkFn
    if (rollbackWriteFn) ioOptions.rollbackWriteFn = rollbackWriteFn
    if (rollbackRenameFn) ioOptions.rollbackRenameFn = rollbackRenameFn
    const outcome = await applyAtomicFileWrites({ writes, deletes }, ioOptions)
    warnings = outcome.warnings
    leftoverPaths = outcome.leftoverPaths
  }

  return Object.freeze({
    dryRun,
    currentVersion,
    minRequiredVersion,
    nextVersion,
    tag: `v${nextVersion}`,
    date,
    section,
    ...(upgradingSection ? { upgradingSection } : {}),
    consumedFiles: changesets.map(card => card.id),
    updatedVersionFiles: [...VERSION_FILES],
    warnings,
    leftoverPaths,
  })
}

async function main() {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      version: { type: 'string' },
      date: { type: 'string' },
      root: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'Usage: pnpm release:prepare [--dry-run] [--version <x.y.z[-pre]|vx.y.z[-pre]>] [--date <YYYY-MM-DD>]',
        '',
        'Requires clean git status for CHANGELOG.md, version manifests, and .changesets/ (unless --dry-run).',
        'Consumes .changesets/*.md cards and updates all release files in an atomic transaction.',
      ].join('\n') + '\n',
    )
    return
  }

  const result = await prepareRelease({
    repoRoot: values.root ?? DEFAULT_ROOT,
    dryRun: values['dry-run'],
    versionOverride: values.version ?? null,
    date: values.date ?? utcToday(),
  })

  const heading = result.dryRun
    ? `[dry-run] Release preview: ${result.currentVersion} -> ${result.nextVersion} (${result.tag})`
    : `Prepared release ${result.tag} (${result.currentVersion} -> ${result.nextVersion})`

  const lines = [
    heading,
    `Changesets (${result.consumedFiles.length}): ${result.consumedFiles.join(', ')}`,
    `Version files: ${result.updatedVersionFiles.join(', ')}`,
    '',
    '--- CHANGELOG.md preview ---',
    result.section,
    '----------------------------',
  ]

  if (!result.dryRun) {
    lines.push(
      '',
      'Next steps:',
      '  1. Review git diff and run: pnpm release:check && pnpm test',
      `  2. Commit release changes: git commit -m "chore(release): ${result.tag}"`,
      `  3. Tag and push when ready: git tag -a ${result.tag} -m "FreeStack ${result.tag}" && git push origin main ${result.tag}`,
    )
  }

  process.stdout.write(lines.join('\n') + '\n')

  if (result.warnings.length > 0) {
    process.stderr.write(`Warning: ${result.warnings.join('\n')}\n`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}

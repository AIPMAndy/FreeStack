import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadChangesets } from './changeset.mjs'
import { assertBalancedFences, extractReleaseNotes, getLatestChangelogVersion } from './changelog.mjs'
import { verifyVersionTargets } from './versions.mjs'

const DEFAULT_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/**
 * Verifies `.changesets/` cards, synchronized version manifests (stable or SemVer §9 prerelease),
 * balanced fences in `CHANGELOG.md`, and alignment with the latest release heading.
 */
export async function checkReleaseState(repoRoot = DEFAULT_ROOT) {
  const rootDir = resolve(repoRoot)
  const changesets = await loadChangesets(join(rootDir, '.changesets'))
  for (const card of changesets) {
    assertBalancedFences(card.details, `changeset "${card.id}"`)
  }
  const { version, targets } = await verifyVersionTargets(rootDir)

  const changelogPath = join(rootDir, 'CHANGELOG.md')
  let changelog
  try {
    changelog = await readFile(changelogPath, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error('Missing CHANGELOG.md at repository root.')
    }
    throw error
  }

  assertBalancedFences(changelog, 'CHANGELOG.md')
  const latest = getLatestChangelogVersion(changelog)
  const expectedTag = `v${version}`
  if (!latest) {
    throw new Error(`CHANGELOG.md does not contain any version heading (expected ## ${expectedTag}).`)
  }
  if (latest.tag !== expectedTag) {
    throw new Error(
      `Latest CHANGELOG.md version (${latest.tag}) does not match package.json version (${expectedTag}).`,
    )
  }

  const notes = extractReleaseNotes(changelog, expectedTag)

  return Object.freeze({
    version,
    tag: expectedTag,
    changesetCount: changesets.length,
    versionFiles: targets.map(target => target.path),
    notesLength: notes.length,
  })
}

async function main() {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  })

  if (values.help) {
    process.stdout.write('Usage: pnpm release:check [--root <dir>]\n')
    return
  }

  const summary = await checkReleaseState(values.root ?? DEFAULT_ROOT)
  process.stdout.write(
    `Release check passed: ${summary.tag} (${summary.versionFiles.length} version files synced, ${summary.changesetCount} pending changeset(s), CHANGELOG.md verified).\n`,
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}

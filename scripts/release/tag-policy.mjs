import { execFileSync } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { compareSemver, parseSemver } from './semver.mjs'

const DEFAULT_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/**
 * Pure release-tag policy evaluator.
 * - Validates `tag` against strict SemVer 2.0.0 §9 with required leading `v`.
 * - Verifies `tag` exists in `existingTags`.
 * - Computes `isPrerelease` and `isLatestStable` using real SemVer §11 precedence
 *   (never lexicographical string ordering).
 */
export function evaluateTagPolicy({ tag, existingTags }) {
  const parsed = parseSemver(tag, { allowPrerelease: true, requireVPrefix: true })
  if (!Array.isArray(existingTags)) {
    throw new Error('existingTags must be an array of Git tag names.')
  }
  const tagSet = new Set(existingTags)
  if (!tagSet.has(parsed.tag)) {
    throw new Error(`Release tag "${parsed.tag}" does not exist in Git tags.`)
  }

  const stableTags = []
  for (const candidate of tagSet) {
    let info
    try {
      info = parseSemver(candidate, { allowPrerelease: true, requireVPrefix: true })
    } catch {
      continue
    }
    if (!info.isPrerelease) {
      stableTags.push(info)
    }
  }

  stableTags.sort((a, b) => compareSemver(a, b))
  const highestStable = stableTags.length > 0 ? stableTags[stableTags.length - 1] : null
  const isLatestStable = !parsed.isPrerelease && (
    highestStable === null || compareSemver(parsed, highestStable) >= 0
  )

  return Object.freeze({
    tag: parsed.tag,
    version: parsed.version,
    isPrerelease: parsed.isPrerelease,
    isLatestStable,
    highestStableTag: highestStable ? highestStable.tag : null,
  })
}

function listGitTags(repoDir) {
  const stdout = execFileSync('git', ['-C', repoDir, 'tag', '--list', 'v*'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

function resolveTagCommit(repoDir, tag) {
  try {
    return execFileSync(
      'git',
      ['-C', repoDir, 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim()
  } catch {
    throw new Error(`Release tag "${tag}" does not point to a valid Git commit.`)
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tag: { type: 'string' },
      'repo-dir': { type: 'string' },
      'github-output': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  })

  if (values.help) {
    process.stdout.write(
      'Usage: node scripts/release/tag-policy.mjs [--repo-dir <dir>] [--github-output <file>] -- <tag>\n',
    )
    return
  }

  const rawTag = values.tag ?? positionals[0]
  if (!rawTag) {
    throw new Error('Missing required release tag (pass via -- <tag> or --tag <tag>).')
  }

  const repoDir = resolve(values['repo-dir'] ?? DEFAULT_ROOT)
  const existingTags = listGitTags(repoDir)
  const policy = evaluateTagPolicy({ tag: rawTag, existingTags })
  const commitSha = resolveTagCommit(repoDir, policy.tag)

  const result = { ...policy, commitSha }

  if (values['github-output']) {
    const outputLines = [
      `tag=${result.tag}`,
      `version=${result.version}`,
      `prerelease=${result.isPrerelease ? 'true' : 'false'}`,
      `is_latest_stable=${result.isLatestStable ? 'true' : 'false'}`,
      `highest_stable_tag=${result.highestStableTag ?? ''}`,
      `commit_sha=${result.commitSha}`,
    ].join('\n') + '\n'
    await appendFile(resolve(values['github-output']), outputLines, 'utf8')
  }

  process.stdout.write(JSON.stringify(result, null, 2) + '\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}

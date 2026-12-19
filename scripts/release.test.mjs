import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { computeNextVersion, loadChangesets, parseChangeset } from './release/changeset.mjs'
import {
  extractReleaseNotes,
  formatEntry,
  getLatestChangelogVersion,
  prependReleaseToChangelog,
  renderVersionSection,
} from './release/changelog.mjs'
import { prepareRelease } from './release/prepare.mjs'
import { checkReleaseState } from './release/check-changesets.mjs'
import { compareCoreSemver, compareSemver, isPrerelease, parseSemver } from './release/semver.mjs'
import { evaluateTagPolicy } from './release/tag-policy.mjs'
import { RELEASE_BACKUP_DIR, VERSION_FILES } from './release/versions.mjs'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const scratchRoot = fileURLToPath(new URL('../.scratch/', import.meta.url))

async function makeTempDir(t, prefix = 'release-') {
  await mkdir(scratchRoot, { recursive: true })
  const dir = await mkdtemp(join(scratchRoot, prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function commitFixture(dir, message = 'commit fixture changes') {
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('add', '-A')
  git('commit', '-m', message)
}

/**
 * Creates a self-contained deterministic repository fixture starting at a fixed version
 * (independent of the real repository's current version). Initializes a real git worktree
 * by default so `prepareRelease` runs the real fail-closed git clean-worktree guard.
 */
async function createFixedRepoFixture(t, startVersion = '1.0.2', { initGit = true } = {}) {
  const dir = await makeTempDir(t, 'release-repo-')
  await mkdir(join(dir, 'template/src'), { recursive: true })
  await mkdir(join(dir, 'website'), { recursive: true })
  await mkdir(join(dir, '.changesets'), { recursive: true })

  await writeFile(join(dir, '.gitignore'), `/${RELEASE_BACKUP_DIR}/\n`)
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'freestack', private: true, version: startVersion }, null, 2) + '\n',
  )
  await writeFile(
    join(dir, 'template/package.json'),
    JSON.stringify({ name: 'launch-assistant', private: true, version: startVersion }, null, 2) + '\n',
  )
  await writeFile(
    join(dir, 'website/package.json'),
    JSON.stringify({ name: 'freestack-website', private: true, version: startVersion }, null, 2) + '\n',
  )
  await writeFile(
    join(dir, 'template/starter.json'),
    JSON.stringify({ generator: 'a7s-builder', version: startVersion, name: 'launch-assistant', source: 'template' }, null, 2) + '\n',
  )
  await writeFile(
    join(dir, 'template/src/starter-meta.ts'),
    `export const starter = {\n  generator: 'a7s-builder',\n  version: '${startVersion}',\n  name: 'launch-assistant',\n  source: 'template',\n}\n`,
  )
  await writeFile(
    join(dir, 'START.md'),
    [
      `# FreeStack · Self-Contained Encyclopedic Agent Build & Launch Guide (\`v${startVersion}\`)`,
      '',
      'Sandbox package example stays pinned: `@cloudflare/sandbox@^1.0.3`.',
      '',
      `- \`FreeStack\` (\`v${startVersion}\`, MIT, \`https://github.com/AIPMAndy/FreeStack\`) is maintained by AIPMAndy.`,
      '',
    ].join('\n'),
  )
  await writeFile(
    join(dir, 'template/AGENTS.md'),
    `# AGENTS.md\n\nThis project was generated with **FreeStack v${startVersion}** (MIT).\n`,
  )
  await writeFile(
    join(dir, 'CHANGELOG.md'),
    [
      '# Changelog',
      '',
      'All notable user-visible changes to **FreeStack** are documented in this file.',
      '',
      `## v${startVersion}`,
      '',
      `Released 2026-12-14 · [View commits](https://github.com/AIPMAndy/FreeStack/commits/v${startVersion})`,
      '',
      '### Features',
      '',
      '- Baseline fixture release.',
      '',
    ].join('\n'),
  )
  await writeFile(join(dir, '.changesets/README.md'), '# Changesets\n')

  if (initGit) {
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Release Test')
    commitFixture(dir, `baseline v${startVersion}`)
  }
  return dir
}

test('semver enforces SemVer 2.0.0 §9 syntax and §11 precedence rules', () => {
  const stable = parseSemver('v1.0.2', { requireVPrefix: true })
  assert.equal(stable.version, '1.0.2')
  assert.equal(stable.tag, 'v1.0.2')
  assert.equal(stable.isPrerelease, false)

  const rc = parseSemver('v1.0.3-rc.1', { requireVPrefix: true })
  assert.equal(rc.version, '1.0.3-rc.1')
  assert.equal(rc.isPrerelease, true)
  assert.equal(isPrerelease('1.0.3-0a.1'), true)
  assert.equal(isPrerelease('1.0.3'), false)

  // SemVer §9 invalid prerelease identifiers must be rejected
  for (const invalid of ['v1.0.3-rc.01', 'v1.0.3-rc..1', 'v1.0.3-01', 'v1.0.3-rc.', 'v1.0.3-.1', 'v1.0.3+build', 'v01.0.0']) {
    assert.throws(() => parseSemver(invalid, { requireVPrefix: true }), /Invalid SemVer/, invalid)
  }
  assert.throws(() => parseSemver('1.0.2', { requireVPrefix: true }), /leading "v"/i)

  // SemVer §11 precedence checks (non-lexicographical)
  assert.equal(compareSemver('v1.10.0', 'v1.2.0'), 1)
  assert.equal(compareSemver('v1.0.3', 'v1.0.3-rc.1'), 1)
  assert.equal(compareSemver('v1.0.3-rc.10', 'v1.0.3-rc.2'), 1)
  assert.equal(compareSemver('v1.0.3-beta', 'v1.0.3-1'), 1)
  assert.equal(compareSemver('v1.0.3-alpha.1', 'v1.0.3-alpha'), 1)
  assert.equal(compareCoreSemver('2.0.0-rc.1', '2.0.0'), 0)

  // P2-B: large integer versions above Number.MAX_SAFE_INTEGER must stay exact and never collide
  const bigA = parseSemver('v9007199254740992.0.0', { requireVPrefix: true })
  const bigB = parseSemver('v9007199254740993.0.0', { requireVPrefix: true })
  assert.equal(bigA.tag, 'v9007199254740992.0.0')
  assert.equal(bigB.tag, 'v9007199254740993.0.0')
  assert.equal(compareSemver(bigA, bigB), -1)
  assert.equal(compareSemver(bigB, bigA), 1)
  assert.equal(computeNextVersion('9007199254740992.0.0', [{ bump: 'major' }]), '9007199254740993.0.0')

  const bigPolicyHigh = evaluateTagPolicy({
    tag: 'v9007199254740993.0.0',
    existingTags: ['v9007199254740992.0.0', 'v9007199254740993.0.0'],
  })
  assert.equal(bigPolicyHigh.tag, 'v9007199254740993.0.0')
  assert.equal(bigPolicyHigh.isLatestStable, true)
  assert.equal(bigPolicyHigh.highestStableTag, 'v9007199254740993.0.0')

  const bigPolicyLow = evaluateTagPolicy({
    tag: 'v9007199254740992.0.0',
    existingTags: ['v9007199254740992.0.0', 'v9007199254740993.0.0'],
  })
  assert.equal(bigPolicyLow.tag, 'v9007199254740992.0.0')
  assert.equal(bigPolicyLow.isLatestStable, false)
  assert.equal(bigPolicyLow.highestStableTag, 'v9007199254740993.0.0')
})

test('evaluateTagPolicy and tag-policy CLI distinguish latest stable, older stable, and prerelease tags', async t => {
  const tags = ['v1.0.0', 'v1.2.0', 'v1.10.0', 'v2.0.0-rc.1']

  const latest = evaluateTagPolicy({ tag: 'v1.10.0', existingTags: tags })
  assert.equal(latest.isPrerelease, false)
  assert.equal(latest.isLatestStable, true)
  assert.equal(latest.highestStableTag, 'v1.10.0')

  const older = evaluateTagPolicy({ tag: 'v1.2.0', existingTags: tags })
  assert.equal(older.isPrerelease, false)
  assert.equal(older.isLatestStable, false)
  assert.equal(older.highestStableTag, 'v1.10.0')

  const pre = evaluateTagPolicy({ tag: 'v2.0.0-rc.1', existingTags: tags })
  assert.equal(pre.isPrerelease, true)
  assert.equal(pre.isLatestStable, false)
  assert.equal(pre.highestStableTag, 'v1.10.0')

  assert.throws(() => evaluateTagPolicy({ tag: 'v1.9.9', existingTags: tags }), /does not exist/i)
  assert.throws(() => evaluateTagPolicy({ tag: 'v1.0.3-rc.01', existingTags: ['v1.0.3-rc.01'] }), /Invalid SemVer/i)

  // End-to-end CLI verification on a temporary git repository
  const gitDir = await makeTempDir(t, 'release-git-')
  const git = (...args) => execFileSync('git', ['-C', gitDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Release Test')
  await writeFile(join(gitDir, 'README.md'), '# test\n')
  git('add', 'README.md')
  git('commit', '-m', 'init')
  git('tag', 'v1.2.0')
  await writeFile(join(gitDir, 'README.md'), '# test 2\n')
  git('add', 'README.md')
  git('commit', '-m', 'second')
  git('tag', 'v1.10.0')

  const ghOut = join(gitDir, 'github-output.txt')
  const stdout = execFileSync(
    process.execPath,
    [join(repoRoot, 'scripts/release/tag-policy.mjs'), '--repo-dir', gitDir, '--github-output', ghOut, '--', 'v1.2.0'],
    { encoding: 'utf8' },
  )
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.tag, 'v1.2.0')
  assert.equal(parsed.isLatestStable, false)
  assert.equal(parsed.highestStableTag, 'v1.10.0')
  assert.match(parsed.commitSha, /^[0-9a-f]{40}$/)

  const outContent = await readFile(ghOut, 'utf8')
  assert.ok(outContent.includes('is_latest_stable=false\n'))
  assert.ok(outContent.includes('prerelease=false\n'))
  assert.ok(outContent.includes('highest_stable_tag=v1.10.0\n'))
})

test('parseChangeset accepts valid cards and handles breaking classification', () => {
  const feat = parseChangeset(
    [
      '---',
      'type: feat # user-visible feature',
      'bump: minor',
      '---',
      '',
      'Added tag-driven release notes extraction from CHANGELOG.md.',
      '',
      'Works with both v-prefixed and bare semver tags.',
      '',
      'Thanks @alice (#42).',
    ].join('\n'),
    'feat-release.md',
  )
  assert.equal(feat.type, 'feat')
  assert.equal(feat.bump, 'minor')
  assert.equal(feat.category, 'feat')
  assert.equal(feat.summary, 'Added tag-driven release notes extraction from CHANGELOG.md.')
  assert.match(feat.details, /Thanks @alice \(#42\)\./)

  const majorPromoted = parseChangeset(
    [
      '---',
      'type: feat',
      'bump: major',
      '---',
      '',
      'Removed legacy single-provider configuration keys in favor of ProviderRegistry.',
    ].join('\n'),
    'major-change.md',
  )
  assert.equal(majorPromoted.category, 'breaking')

  const breaking = parseChangeset(
    [
      '---',
      'type: breaking',
      'bump: major',
      '---',
      '',
      'Dropped support for Node.js 22 in favor of Node.js 24 LTS!',
    ].join('\n'),
    'node-24.md',
  )
  assert.equal(breaking.category, 'breaking')
})

test('parseChangeset rejects malformed frontmatter, invalid enums, multi-sentence summaries, and missing punctuation', () => {
  assert.throws(() => parseChangeset('No frontmatter at all.', 'no-fm.md'), /missing YAML frontmatter/i)
  assert.throws(() => parseChangeset('---\ntype: chore\nbump: patch\n---\n\nUpdated internal helper.', 'bad-type.md'), /invalid type/i)
  assert.throws(() => parseChangeset('---\ntype: fix\nbump: huge\n---\n\nFixed typo.', 'bad-bump.md'), /invalid bump/i)
  assert.throws(() => parseChangeset('---\ntype: breaking\nbump: minor\n---\n\nChanged public CLI flag.', 'breaking-minor.md'), /must use "bump: major"/i)
  assert.throws(() => parseChangeset('---\ntype: fix\nbump: patch\n---\n\nMissing trailing period', 'no-period.md'), /must end with/i)
  assert.throws(() => parseChangeset('---\ntype: fix\nbump: patch\n---\n\nFirst sentence. Second sentence.', 'two-sentences.md'), /exactly one English sentence/i)
  assert.throws(() => parseChangeset('---\ntype: fix\nbump: patch\n---\n\nFirst line.\nSecond line without blank separator.', 'no-blank.md'), /single line followed by a blank line/i)
  assert.throws(() => parseChangeset('---\ntype: fix\nbump: patch\n---\n\n- Bullet prefix is disallowed.', 'bullet.md'), /plain prose/i)
})

test('computeNextVersion enforces major > minor > patch precedence and prerelease graduation', () => {
  assert.equal(computeNextVersion('1.0.2', [{ bump: 'patch' }]), '1.0.3')
  assert.equal(computeNextVersion('1.0.2', [{ bump: 'patch' }, { bump: 'minor' }]), '1.1.0')
  assert.equal(computeNextVersion('1.0.2', [{ bump: 'minor' }, { bump: 'major' }, { bump: 'patch' }]), '2.0.0')
  assert.equal(computeNextVersion('1.0.3-rc.1', [{ bump: 'patch' }]), '1.0.3')
  assert.equal(computeNextVersion('1.0.3-rc.1', [{ bump: 'minor' }]), '1.1.0')
  assert.equal(computeNextVersion('2.0.0-rc.1', [{ bump: 'major' }]), '2.0.0')
  assert.throws(() => computeNextVersion('1.0.2', []), /at least one changeset/i)
  assert.throws(() => computeNextVersion('not-semver', [{ bump: 'patch' }]), /Invalid SemVer/i)
})

test('formatEntry folds prose tightly, preserves structured blocks, and rejects unclosed code fences', () => {
  const folded = formatEntry(
    'Added automated release tooling.',
    'Runs in GitHub Actions\nwithout third-party packages.\n\nThanks @bob (#9).',
  )
  assert.equal(
    folded,
    '- Added automated release tooling. Runs in GitHub Actions without third-party packages. Thanks @bob (#9).',
  )

  const withCodeAndList = formatEntry(
    'Added release CLI commands.',
    [
      'Use the new script before tagging:',
      '',
      '```sh',
      'pnpm release:prepare --dry-run',
      '```',
      '',
      '- Preview the version bump.',
      '- Inspect the rendered section.',
    ].join('\n'),
  )
  assert.equal(
    withCodeAndList,
    [
      '- Added release CLI commands. Use the new script before tagging:',
      '',
      '  ```sh',
      '  pnpm release:prepare --dry-run',
      '  ```',
      '',
      '  - Preview the version bump.',
      '  - Inspect the rendered section.',
    ].join('\n'),
  )

  // P2-4: unclosed fences must be rejected fail-closed
  assert.throws(
    () => formatEntry('Added shell snippet.', '~~~sh\npnpm release:check'),
    /Unclosed fenced code block/i,
  )
  assert.throws(
    () => renderVersionSection({
      version: '1.0.3',
      previousVersion: '1.0.2',
      date: '2026-12-16',
      changesets: [{ id: 'broken.md', type: 'fix', bump: 'patch', category: 'fix', summary: 'Fixed snippet.', details: '```ts\nconst x = 1' }],
    }),
    /Unclosed fenced code block/i,
  )
})

test('renderVersionSection orders groups consistently and emits compare links', () => {
  const section = renderVersionSection({
    version: '2.0.0',
    previousVersion: '1.0.2',
    date: '2026-12-16',
    changesets: [
      { type: 'docs', bump: 'patch', category: 'docs', summary: 'Documented release automation.', details: '' },
      { type: 'fix', bump: 'patch', category: 'fix', summary: 'Fixed dry-run output formatting.', details: '' },
      { type: 'feat', bump: 'minor', category: 'feat', summary: 'Added release preparation CLI.', details: '' },
      { type: 'breaking', bump: 'major', category: 'breaking', summary: 'Dropped deprecated config format.', details: '' },
    ],
  })

  assert.ok(section.startsWith('## v2.0.0\n\nReleased 2026-12-16 · [Compare with v1.0.2](https://github.com/AIPMAndy/FreeStack/compare/v1.0.2...v2.0.0)'))
  const order = ['### Breaking Changes', '### Features', '### Bug Fixes', '### Documentation']
  const indices = order.map(heading => section.indexOf(heading))
  assert.ok(indices.every(idx => idx !== -1))
  assert.deepEqual(indices, [...indices].sort((a, b) => a - b))

  const initial = renderVersionSection({
    version: '1.0.0',
    previousVersion: null,
    date: '2026-12-14',
    changesets: [{ type: 'feat', bump: 'minor', category: 'feat', summary: 'Initial release.', details: '' }],
  })
  assert.ok(initial.includes('[View commits](https://github.com/AIPMAndy/FreeStack/commits/v1.0.0)'))
  assert.ok(!initial.includes('### Bug Fixes'))
})

test('extractReleaseNotes ignores headings inside balanced fences, rejects unclosed fences and invalid tags', () => {
  const sample = [
    '# Changelog',
    '',
    '## v1.1.0',
    '',
    'Released 2026-12-20 · [Compare with v1.0.2](https://github.com/AIPMAndy/FreeStack/compare/v1.0.2...v1.1.0)',
    '',
    '### Features',
    '',
    '- Added fenced code example support.',
    '',
    '  ```md',
    '  ## v9.9.9',
    '  This heading is inside a code fence and must not terminate extraction.',
    '  ```',
    '',
    '## v1.0.2',
    '',
    'Released 2026-12-14',
    '',
    '### Bug Fixes',
    '',
    '- Fixed edge case.',
  ].join('\n')

  const v110 = extractReleaseNotes(sample, 'v1.1.0')
  assert.ok(v110.includes('## v9.9.9'))
  assert.ok(!v110.includes('Fixed edge case.'))
  assert.ok(extractReleaseNotes(sample, '1.0.2').includes('Fixed edge case.'))

  assert.throws(() => extractReleaseNotes(sample, 'v9.9.9'), /not found in CHANGELOG\.md/i)
  assert.throws(() => extractReleaseNotes(sample, 'v1.0.3-rc.01'), /Invalid SemVer/i)
  assert.throws(
    () => prependReleaseToChangelog(sample, '## v1.1.0\n\nDuplicate.', '1.1.0'),
    /already contains an entry for v1\.1\.0/i,
  )

  const unclosedChangelog = [
    '# Changelog',
    '',
    '## v1.0.3',
    '',
    '### Features',
    '',
    '- Broken example.',
    '',
    '  ~~~sh',
    '  echo unclosed',
    '',
    '## v1.0.2',
    '',
    '- Older release that must not be swallowed.',
  ].join('\n')

  assert.throws(() => extractReleaseNotes(unclosedChangelog, 'v1.0.3'), /Unclosed fenced code block/i)
  assert.throws(() => getLatestChangelogVersion(unclosedChangelog), /Unclosed fenced code block/i)
})

test('P1-1: fixed fixture supports --dry-run and consecutive releases (1.0.2 -> 1.0.3 -> 1.1.0)', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')

  // First release: patch (1.0.2 -> 1.0.3)
  await writeFile(
    join(dir, '.changesets/fix-notes.md'),
    '---\ntype: fix\nbump: patch\n---\n\nFixed release note extraction when code fences contain headings.\n',
  )
  commitFixture(dir, 'add patch card')

  const beforePkg = await readFile(join(dir, 'package.json'), 'utf8')
  const beforeChangelog = await readFile(join(dir, 'CHANGELOG.md'), 'utf8')
  const preview = await prepareRelease({ repoRoot: dir, dryRun: true, date: '2026-12-16' })
  assert.equal(preview.dryRun, true)
  assert.equal(preview.nextVersion, '1.0.3')
  assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), beforePkg)
  assert.equal(await readFile(join(dir, 'CHANGELOG.md'), 'utf8'), beforeChangelog)
  assert.equal((await readdir(join(dir, '.changesets'))).length, 2)

  const first = await prepareRelease({ repoRoot: dir, dryRun: false, date: '2026-12-16' })
  assert.equal(first.nextVersion, '1.0.3')
  assert.deepEqual(await readdir(join(dir, '.changesets')), ['README.md'])
  assert.equal((await checkReleaseState(dir)).tag, 'v1.0.3')
  commitFixture(dir, 'release v1.0.3')

  // Second consecutive release: minor (1.0.3 -> 1.1.0)
  await writeFile(
    join(dir, '.changesets/add-automation.md'),
    '---\ntype: feat\nbump: minor\n---\n\nAdded tag-driven website deployment.\n\nThanks @contributor (#189).\n',
  )
  commitFixture(dir, 'add minor card')

  const loaded = await loadChangesets(join(dir, '.changesets'))
  assert.equal(loaded.length, 1)

  const second = await prepareRelease({ repoRoot: dir, dryRun: false, date: '2026-12-17' })
  assert.equal(second.nextVersion, '1.1.0')
  assert.deepEqual(await readdir(join(dir, '.changesets')), ['README.md'])

  for (const rel of ['package.json', 'template/package.json', 'template/starter.json']) {
    assert.equal(JSON.parse(await readFile(join(dir, rel), 'utf8')).version, '1.1.0', rel)
  }
  const startAfterMinor = await readFile(join(dir, 'START.md'), 'utf8')
  assert.match(startAfterMinor, /# FreeStack .* \(`v1\.1\.0`\)/)
  assert.match(startAfterMinor, /- `FreeStack` \(`v1\.1\.0`, MIT/)
  assert.match(startAfterMinor, /@cloudflare\/sandbox@\^1\.0\.3/, 'Must never rewrite sandbox package version in START.md')
  assert.match(await readFile(join(dir, 'template/AGENTS.md'), 'utf8'), /\*\*FreeStack v1\.1\.0\*\*/)
  assert.match(await readFile(join(dir, 'template/src/starter-meta.ts'), 'utf8'), /version:\s*'1\.1\.0'/)

  const changelog = await readFile(join(dir, 'CHANGELOG.md'), 'utf8')
  const v110 = extractReleaseNotes(changelog, 'v1.1.0')
  assert.ok(v110.includes('Compare with v1.0.3'))
  assert.ok(v110.includes('Thanks @contributor (#189).'))
  assert.ok(extractReleaseNotes(changelog, 'v1.0.3').includes('Compare with v1.0.2'))
  assert.equal((await checkReleaseState(dir)).tag, 'v1.1.0')
})

test('P1-3: prepareRelease rejects --version overrides that downgrade below changeset requirements', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')
  await writeFile(
    join(dir, '.changesets/breaking-change.md'),
    '---\ntype: breaking\nbump: major\n---\n\nReplaced legacy config key with structured bindings.\n',
  )
  commitFixture(dir, 'add breaking card')

  await assert.rejects(
    () => prepareRelease({ repoRoot: dir, versionOverride: '1.0.3', date: '2026-12-16' }),
    /does not satisfy the minimum version required.*2\.0\.0/i,
  )
  await assert.rejects(
    () => prepareRelease({ repoRoot: dir, versionOverride: '1.9.0', date: '2026-12-16' }),
    /does not satisfy the minimum version required.*2\.0\.0/i,
  )

  // Both 2.0.0-rc.1 and 2.0.0 satisfy core >= 2.0.0
  const rcPreview = await prepareRelease({ repoRoot: dir, dryRun: true, versionOverride: '2.0.0-rc.1', date: '2026-12-16' })
  assert.equal(rcPreview.nextVersion, '2.0.0-rc.1')

  const stablePreview = await prepareRelease({ repoRoot: dir, dryRun: true, versionOverride: '2.0.0', date: '2026-12-16' })
  assert.equal(stablePreview.nextVersion, '2.0.0')
})

test('P2-2: full prerelease lifecycle (1.0.2 -> 1.0.3-rc.1 -> 1.0.3) passes check and notes extraction', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')
  await writeFile(
    join(dir, '.changesets/rc-fix.md'),
    '---\ntype: fix\nbump: patch\n---\n\nHardened tag policy validation for release candidates.\n',
  )
  commitFixture(dir, 'add rc card')

  const rc = await prepareRelease({ repoRoot: dir, versionOverride: '1.0.3-rc.1', date: '2026-12-16' })
  assert.equal(rc.tag, 'v1.0.3-rc.1')
  assert.equal((await checkReleaseState(dir)).tag, 'v1.0.3-rc.1')
  commitFixture(dir, 'release v1.0.3-rc.1')

  const extractedRc = execFileSync(
    process.execPath,
    [join(repoRoot, 'scripts/release/extract-notes.mjs'), '--changelog', join(dir, 'CHANGELOG.md'), '--', 'v1.0.3-rc.1'],
    { encoding: 'utf8' },
  )
  assert.ok(extractedRc.includes('Compare with v1.0.2'))
  assert.ok(extractedRc.includes('Hardened tag policy validation for release candidates.'))

  // Graduate from 1.0.3-rc.1 to stable 1.0.3
  await writeFile(
    join(dir, '.changesets/final-polish.md'),
    '---\ntype: fix\nbump: patch\n---\n\nFinalized release candidate for stable launch.\n',
  )
  commitFixture(dir, 'add graduation card')
  const finalRelease = await prepareRelease({ repoRoot: dir, date: '2026-12-17' })
  assert.equal(finalRelease.tag, 'v1.0.3')
  assert.equal((await checkReleaseState(dir)).tag, 'v1.0.3')
  assert.ok(extractReleaseNotes(await readFile(join(dir, 'CHANGELOG.md'), 'utf8'), 'v1.0.3').includes('Compare with v1.0.3-rc.1'))
})

async function assertNoReleaseTempFiles(dir) {
  for (const sub of ['', 'template', 'template/src', 'website', '.changesets']) {
    const entries = await readdir(join(dir, sub))
    const leftover = entries.filter(name => (name.includes('.a7s-') && name.endsWith('.tmp')) || name === '.release-backup')
    assert.deepEqual(leftover, [], `Unexpected leftover temp/backup entries in ${sub || '.'}: ${leftover.join(', ')}`)
  }
}

test('P1-A: partial-byte write failure leaves all 6 files and cards untouched with zero leftover temp files', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')
  await writeFile(join(dir, '.changesets/a-card.md'), '---\ntype: fix\nbump: patch\n---\n\nFirst atomic test card.\n')
  await writeFile(join(dir, '.changesets/b-card.md'), '---\ntype: docs\nbump: patch\n---\n\nSecond atomic test card.\n')
  commitFixture(dir, 'add cards')

  const trackedPaths = ['CHANGELOG.md', ...VERSION_FILES]
  const originals = new Map()
  for (const rel of trackedPaths) {
    originals.set(rel, await readFile(join(dir, rel), 'utf8'))
  }

  let writeCalls = 0
  const partialFailingWriteFn = async (targetPath, content, encoding) => {
    writeCalls++
    // Simulate writing the first 8 bytes of the 3rd file (template/package.json) before failing mid-write
    if (writeCalls === 3) {
      await writeFile(targetPath, String(content).slice(0, 8), encoding)
      throw new Error('Simulated partial-byte disk I/O error on template/package.json')
    }
    return writeFile(targetPath, content, encoding)
  }

  await assert.rejects(
    () => prepareRelease({ repoRoot: dir, date: '2026-12-16', writeFn: partialFailingWriteFn }),
    /Simulated partial-byte disk I\/O error/,
  )

  for (const rel of trackedPaths) {
    assert.equal(await readFile(join(dir, rel), 'utf8'), originals.get(rel), `${rel} must be untouched/restored`)
  }
  assert.deepEqual((await readdir(join(dir, '.changesets'))).sort(), ['README.md', 'a-card.md', 'b-card.md'])
  await assertNoReleaseTempFiles(dir)
})

test('P1-A: failure moving the second changeset card rolls back all 6 files and restores both cards', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')
  const cardAContent = '---\ntype: fix\nbump: patch\n---\n\nFirst card in two-card rollback test.\n'
  const cardBContent = '---\ntype: feat\nbump: minor\n---\n\nSecond card in two-card rollback test.\n'
  await writeFile(join(dir, '.changesets/a-first.md'), cardAContent)
  await writeFile(join(dir, '.changesets/b-second.md'), cardBContent)
  commitFixture(dir, 'add two cards')

  const trackedPaths = ['CHANGELOG.md', ...VERSION_FILES]
  const originals = new Map()
  for (const rel of trackedPaths) {
    originals.set(rel, await readFile(join(dir, rel), 'utf8'))
  }

  let renameCalls = 0
  const secondCardRenameIndex = trackedPaths.length + 2
  const failSecondCardRenameFn = async (fromPath, toPath) => {
    renameCalls++
    // trackedPaths.length renames swap CHANGELOG + VERSION_FILES; +1 moves a-first.md; +2 moves b-second.md -> fail here
    if (renameCalls === secondCardRenameIndex) {
      throw new Error('Simulated error moving second changeset card')
    }
    return rename(fromPath, toPath)
  }

  await assert.rejects(
    () => prepareRelease({ repoRoot: dir, date: '2026-12-16', renameFn: failSecondCardRenameFn }),
    /Simulated error moving second changeset card/,
  )

  for (const rel of trackedPaths) {
    assert.equal(await readFile(join(dir, rel), 'utf8'), originals.get(rel), `${rel} must be restored`)
  }
  assert.deepEqual((await readdir(join(dir, '.changesets'))).sort(), ['README.md', 'a-first.md', 'b-second.md'])
  assert.equal(await readFile(join(dir, '.changesets/a-first.md'), 'utf8'), cardAContent)
  assert.equal(await readFile(join(dir, '.changesets/b-second.md'), 'utf8'), cardBContent)
  await assertNoReleaseTempFiles(dir)
})

test('P1-A: failure during Phase 2 target rename rolls back previously swapped files cleanly', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')
  await writeFile(join(dir, '.changesets/swap-fail.md'), '---\ntype: fix\nbump: patch\n---\n\nPhase 2 rename rollback test.\n')
  commitFixture(dir, 'add swap-fail card')

  const trackedPaths = ['CHANGELOG.md', ...VERSION_FILES]
  const originals = new Map()
  for (const rel of trackedPaths) {
    originals.set(rel, await readFile(join(dir, rel), 'utf8'))
  }

  let renameCalls = 0
  const failThirdSwapRenameFn = async (fromPath, toPath) => {
    renameCalls++
    if (renameCalls === 3) {
      throw new Error('Simulated Phase 2 rename failure on template/package.json')
    }
    return rename(fromPath, toPath)
  }

  await assert.rejects(
    () => prepareRelease({ repoRoot: dir, date: '2026-12-16', renameFn: failThirdSwapRenameFn }),
    /Simulated Phase 2 rename failure/,
  )

  for (const rel of trackedPaths) {
    assert.equal(await readFile(join(dir, rel), 'utf8'), originals.get(rel), `${rel} must be restored`)
  }
  assert.deepEqual((await readdir(join(dir, '.changesets'))).sort(), ['README.md', 'swap-fail.md'])
  await assertNoReleaseTempFiles(dir)
})

test('R4 commit-point: first and last backup unlink failures succeed with warnings, consistent state, and ignored leftovers', async t => {
  const lastBackupIndex = VERSION_FILES.length + 1 + 2 // CHANGELOG + VERSION_FILES + 2 changeset cards
  for (const failTargetIndex of [1, lastBackupIndex]) {
    const dir = await createFixedRepoFixture(t, '1.0.2')
    await writeFile(join(dir, '.changesets/a-fix.md'), '---\ntype: fix\nbump: patch\n---\n\nFirst card for cleanup test.\n')
    await writeFile(join(dir, '.changesets/b-feat.md'), '---\ntype: feat\nbump: minor\n---\n\nSecond card for cleanup test.\n')
    commitFixture(dir, 'add cleanup cards')

    const seenTargets = []
    let failingPath = null
    let failAttempts = 0
    const failingUnlinkFn = async targetPath => {
      if (!seenTargets.includes(targetPath)) {
        seenTargets.push(targetPath)
        if (seenTargets.length === failTargetIndex) {
          failingPath = targetPath
        }
      }
      if (targetPath === failingPath) {
        failAttempts++
        throw new Error(`Simulated EBUSY on backup #${failTargetIndex}`)
      }
      return unlink(targetPath)
    }

    // Must resolve cleanly (exit 0 semantics) after commit point even when cleanup fails after retries
    const result = await prepareRelease({ repoRoot: dir, date: '2026-12-16', unlinkFn: failingUnlinkFn })
    assert.equal(result.tag, 'v1.1.0')
    assert.equal(failAttempts, 3, `Expected 1 initial try + 2 retries for backup #${failTargetIndex}`)
    assert.equal(result.leftoverPaths.length, 1)
    assert.ok(result.leftoverPaths[0].startsWith(`${RELEASE_BACKUP_DIR}/`))
    assert.ok(result.warnings.join('\n').includes(result.leftoverPaths[0]))

    // Release state is fully consistent and release:check ignores leftovers under .changesets/.release-backup/
    const checked = await checkReleaseState(dir)
    assert.equal(checked.tag, 'v1.1.0')
    assert.equal(checked.changesetCount, 0)
    assert.equal((await loadChangesets(join(dir, '.changesets'))).length, 0)

    // Leftover file actually exists at the reported path
    const leftoverBytes = await readFile(join(dir, result.leftoverPaths[0]), 'utf8')
    assert.ok(leftoverBytes.length > 0)
  }

  // Transient failure (fails twice, succeeds on 3rd attempt) cleans up completely with zero warnings
  const retryDir = await createFixedRepoFixture(t, '1.0.2')
  await writeFile(join(retryDir, '.changesets/a-fix.md'), '---\ntype: fix\nbump: patch\n---\n\nTransient unlink retry test.\n')
  commitFixture(retryDir, 'add retry card')
  let transientCalls = 0
  const transientUnlinkFn = async targetPath => {
    transientCalls++
    if (transientCalls <= 2) throw new Error('Transient EBUSY')
    return unlink(targetPath)
  }
  const retried = await prepareRelease({ repoRoot: retryDir, date: '2026-12-16', unlinkFn: transientUnlinkFn })
  assert.equal(retried.tag, 'v1.0.3')
  assert.deepEqual(retried.leftoverPaths, [])
  assert.deepEqual(retried.warnings, [])
  await assertNoReleaseTempFiles(retryDir)
})

test('R4 rollback failure: preserves unrestored package.json backup, reports recovery path, and restores all other targets', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')
  const cardAContent = '---\ntype: fix\nbump: patch\n---\n\nFirst card in rollback-failure test.\n'
  const cardBContent = '---\ntype: feat\nbump: minor\n---\n\nSecond card in rollback-failure test.\n'
  await writeFile(join(dir, '.changesets/a-first.md'), cardAContent)
  await writeFile(join(dir, '.changesets/b-second.md'), cardBContent)
  commitFixture(dir, 'add rollback-failure cards')

  const trackedPaths = ['CHANGELOG.md', ...VERSION_FILES]
  const originals = new Map()
  for (const rel of trackedPaths) {
    originals.set(rel, await readFile(join(dir, rel), 'utf8'))
  }

  const rootPkgPath = join(dir, 'package.json')
  const secondCardRenameIndex = trackedPaths.length + 2
  let renameCalls = 0
  const failSecondCardRenameFn = async (fromPath, toPath) => {
    renameCalls++
    if (renameCalls === secondCardRenameIndex) {
      throw new Error('Simulated error moving second card')
    }
    return rename(fromPath, toPath)
  }
  const failRootPkgRollbackRenameFn = async (fromPath, toPath) => {
    if (toPath === rootPkgPath) {
      throw new Error('Simulated EACCES restoring package.json via rename')
    }
    return rename(fromPath, toPath)
  }
  const failRootPkgRollbackWriteFn = async (targetPath, content, encoding) => {
    if (targetPath.includes('.package.json.a7s-restore-')) {
      throw new Error('Simulated ENOSPC writing package.json snapshot restore')
    }
    return writeFile(targetPath, content, encoding)
  }

  let thrownError = null
  try {
    await prepareRelease({
      repoRoot: dir,
      date: '2026-12-16',
      renameFn: failSecondCardRenameFn,
      rollbackRenameFn: failRootPkgRollbackRenameFn,
      rollbackWriteFn: failRootPkgRollbackWriteFn,
    })
  } catch (error) {
    thrownError = error
  }

  assert.ok(thrownError, 'Expected prepareRelease to throw on failed rollback')
  assert.match(thrownError.message, /package\.json/)
  assert.match(thrownError.message, /git checkout -- package\.json/)

  // Extract reported backup path and verify the exact original package.json backup is preserved on disk
  const backupMatch = thrownError.message.match(/backup preserved at ([^\s;)]+)/)
  assert.ok(backupMatch, `Expected backup path in error message: ${thrownError.message}`)
  const preservedBackupRel = backupMatch[1]
  assert.ok(preservedBackupRel.startsWith(`${RELEASE_BACKUP_DIR}/`))
  assert.equal(await readFile(join(dir, preservedBackupRel), 'utf8'), originals.get('package.json'))

  // All other 5 files and both changeset cards must be completely restored
  for (const rel of trackedPaths) {
    if (rel === 'package.json') continue
    assert.equal(await readFile(join(dir, rel), 'utf8'), originals.get(rel), `${rel} must be restored`)
  }
  assert.equal(await readFile(join(dir, '.changesets/a-first.md'), 'utf8'), cardAContent)
  assert.equal(await readFile(join(dir, '.changesets/b-second.md'), 'utf8'), cardBContent)

  // Only the unrestored package.json backup remains in the backup files directory
  const runDirs = await readdir(join(dir, RELEASE_BACKUP_DIR))
  assert.equal(runDirs.length, 1)
  const remainingFileBackups = await readdir(join(dir, RELEASE_BACKUP_DIR, runDirs[0], 'files'))
  assert.equal(remainingFileBackups.length, 1)
  assert.match(remainingFileBackups[0], /package\.json$/)
})

test('R4 worktree guard: refuses uncommitted changes in release targets or .changesets/ while allowing --dry-run', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')
  await writeFile(join(dir, '.changesets/ready-card.md'), '---\ntype: fix\nbump: patch\n---\n\nCommitted release card.\n')
  commitFixture(dir, 'add committed card')

  // 1. Dirty tracked target file blocks real prepare, but --dry-run still works
  const origPkg = await readFile(join(dir, 'package.json'), 'utf8')
  await writeFile(join(dir, 'package.json'), origPkg + '\n')
  await assert.rejects(
    () => prepareRelease({ repoRoot: dir, date: '2026-12-16' }),
    /uncommitted changes.*Commit or stash/is,
  )
  const dryDirty = await prepareRelease({ repoRoot: dir, dryRun: true, date: '2026-12-16' })
  assert.equal(dryDirty.tag, 'v1.0.3')
  await writeFile(join(dir, 'package.json'), origPkg)

  // 2. Untracked card in .changesets/ blocks real prepare, but --dry-run still works
  await writeFile(join(dir, '.changesets/untracked.md'), '---\ntype: docs\nbump: patch\n---\n\nUncommitted docs card.\n')
  await assert.rejects(
    () => prepareRelease({ repoRoot: dir, date: '2026-12-16' }),
    /uncommitted changes.*untracked\.md/is,
  )
  assert.equal((await prepareRelease({ repoRoot: dir, dryRun: true, date: '2026-12-16' })).tag, 'v1.0.3')

  // 3. After committing all changeset cards, real prepare succeeds cleanly
  commitFixture(dir, 'add untracked card')
  const ok = await prepareRelease({ repoRoot: dir, date: '2026-12-16' })
  assert.equal(ok.tag, 'v1.0.3')
  assert.equal((await checkReleaseState(dir)).tag, 'v1.0.3')
  await assertNoReleaseTempFiles(dir)
})

test('R4 fail-closed git guard: refuses real prepare when git is unavailable or outside repo root, while dry-run still previews', async t => {
  const dir = await createFixedRepoFixture(t, '1.0.2')
  const cardContent = '---\ntype: fix\nbump: patch\n---\n\nCommitted card for missing-git test.\n'
  await writeFile(join(dir, '.changesets/ready.md'), cardContent)
  commitFixture(dir, 'add card')

  const trackedPaths = ['CHANGELOG.md', ...VERSION_FILES]
  const originals = new Map()
  for (const rel of trackedPaths) {
    originals.set(rel, await readFile(join(dir, rel), 'utf8'))
  }

  // Empty directory for PATH so `git` cannot be executed
  const emptyBinDir = await makeTempDir(t, 'no-git-path-')
  const prepareScript = join(repoRoot, 'scripts/release/prepare.mjs')

  // 1. Real prepare without git must exit non-zero and leave all files & cards untouched
  const realRun = spawnSync(
    process.execPath,
    [prepareScript, '--root', dir, '--date', '2026-12-16'],
    { env: { PATH: emptyBinDir }, encoding: 'utf8' },
  )
  assert.notEqual(realRun.status, 0, 'Expected non-zero exit when git is unavailable')
  assert.match(realRun.stderr, /git worktree status could not be verified|git executable was not found/i)

  for (const rel of trackedPaths) {
    assert.equal(await readFile(join(dir, rel), 'utf8'), originals.get(rel), `${rel} must remain unchanged`)
  }
  assert.equal(await readFile(join(dir, '.changesets/ready.md'), 'utf8'), cardContent)
  await assertNoReleaseTempFiles(dir)

  // 2. Dry-run under the exact same no-git PATH must still preview cleanly with exit 0
  const dryRun = spawnSync(
    process.execPath,
    [prepareScript, '--root', dir, '--date', '2026-12-16', '--dry-run'],
    { env: { PATH: emptyBinDir }, encoding: 'utf8' },
  )
  assert.equal(dryRun.status, 0, `Expected exit 0 for dry-run without git, got stderr: ${dryRun.stderr}`)
  assert.match(dryRun.stdout, /\[dry-run\] Release preview: 1\.0\.2 -> 1\.0\.3 \(v1\.0\.3\)/)
  for (const rel of trackedPaths) {
    assert.equal(await readFile(join(dir, rel), 'utf8'), originals.get(rel), `${rel} must remain unchanged after dry-run`)
  }

  // 3. Non-git directory (not a git repository root) also blocks real prepare while allowing dry-run
  const nonGitDir = await createFixedRepoFixture(t, '1.0.2', { initGit: false })
  await writeFile(join(nonGitDir, '.changesets/no-git.md'), cardContent)
  await assert.rejects(
    () => prepareRelease({ repoRoot: nonGitDir, date: '2026-12-16' }),
    /outside a git repository root|git worktree status could not be verified/i,
  )
  const nonGitDry = await prepareRelease({ repoRoot: nonGitDir, dryRun: true, date: '2026-12-16' })
  assert.equal(nonGitDry.tag, 'v1.0.3')
})

test('real repository CHANGELOG.md and release state pass check and extract v1.0.0, v1.0.1, v1.0.2', async () => {
  const state = await checkReleaseState(repoRoot)
  assert.equal(state.tag, `v${state.version}`)
  assert.equal(state.versionFiles.length, VERSION_FILES.length)

  const changelog = await readFile(join(repoRoot, 'CHANGELOG.md'), 'utf8')
  const latest = getLatestChangelogVersion(changelog)
  assert.equal(latest?.tag, state.tag)

  for (const tag of ['v1.0.2', 'v1.0.1', 'v1.0.0']) {
    const notes = extractReleaseNotes(changelog, tag)
    assert.ok(notes.length > 40, `Expected non-empty notes for ${tag}`)
    for (const [, url] of notes.matchAll(/https:\/\/github\.com\/([^\s)]+)/g)) {
      assert.ok(url.startsWith('AIPMAndy/FreeStack/') || url.startsWith('A7s-AI/a7s-builder/'), `Unexpected GitHub URL in ${tag}: ${url}`)
    }
  }

  const cliNotes = execFileSync(
    process.execPath,
    [join(repoRoot, 'scripts/release/extract-notes.mjs'), '--', 'v1.0.2'],
    { encoding: 'utf8' },
  )
  assert.ok(cliNotes.includes('Compare with v1.0.1'))
})

test('parseChangeset and prepareRelease support optional upgrade frontmatter blocks and prepend UPGRADING.md', async t => {
  const card = parseChangeset(
    [
      '---',
      'type: feat',
      'bump: minor',
      'upgrade:',
      '  action: "Adopt theme tokens & resolve #123 upgrade path."',
      '  files:',
      '    - src/styles/tokens.css',
      '    - src/routes/__root.tsx',
      '  handoff:',
      '    - Run pnpm install --frozen-lockfile and pnpm run build.',
      '---',
      '',
      'Added semantic OKLCH theme presets and modular kernel hooks.',
    ].join('\n'),
    'theme-kernel.md',
  )
  assert.equal(card.upgrade?.action, 'Adopt theme tokens & resolve #123 upgrade path.')
  assert.deepEqual(card.upgrade?.files, ['src/styles/tokens.css', 'src/routes/__root.tsx'])
  assert.deepEqual(card.upgrade?.handoff, ['Run pnpm install --frozen-lockfile and pnpm run build.'])

  const dir = await createFixedRepoFixture(t, '1.1.3')
  await writeFile(
    join(dir, 'UPGRADING.md'),
    '# Upgrading an FreeStack Project\n\n## Agent Upgrade Protocol\n\n1. Inspect starter.json.\n\n---\n\n## v1.1.3\n\nReleased 2026-12-17\n\n- **Action required**: Optional.\n',
    'utf8',
  )
  await writeFile(
    join(dir, '.changesets', 'theme-kernel.md'),
    [
      '---',
      'type: feat',
      'bump: minor',
      'upgrade:',
      '  action: "Adopt theme tokens & resolve #123 upgrade path."',
      '  files:',
      '    - src/styles/tokens.css',
      '  handoff:',
      '    - Run pnpm run build.',
      '---',
      '',
      'Added semantic OKLCH theme presets and modular kernel hooks.',
    ].join('\n') + '\n',
    'utf8',
  )
  commitFixture(dir, 'chore: add upgrading fixture and changeset')

  const outcome = await prepareRelease({ repoRoot: dir, date: '2026-12-18' })
  assert.equal(outcome.nextVersion, '1.2.0')
  assert.ok(outcome.upgradingSection?.includes('## v1.2.0'))

  const updatedUpgrading = await readFile(join(dir, 'UPGRADING.md'), 'utf8')
  const posProtocol = updatedUpgrading.indexOf('## Agent Upgrade Protocol')
  const posNew = updatedUpgrading.indexOf('## v1.2.0')
  const posOld = updatedUpgrading.indexOf('## v1.1.3')
  assert.ok(posProtocol >= 0 && posNew > posProtocol && posOld > posNew, 'new version must prepend right before prior version heading')
  assert.ok(updatedUpgrading.includes('`src/styles/tokens.css`'))
  assert.ok(updatedUpgrading.includes('Run pnpm run build.'))
})

import { execFileSync } from 'node:child_process'

function stripSensitiveEnv(sourceEnv) {
  const cleaned = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (
      key === 'A7S_STATS_API_KEY' ||
      key === 'A7S_SECRET_KEY' ||
      key === 'FREESTACK_ADMIN_AGENT_KEY' ||
      /^A7S_.*(?:KEY|TOKEN|SECRET)$/i.test(key)
    ) {
      continue
    }
    cleaned[key] = value
  }
  return cleaned
}

function command(cwd, file, args, input) {
  const env = stripSensitiveEnv(process.env)
  try {
    return execFileSync(file, args, {
      cwd, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' },
      ...(file === 'pnpm' ? {} : { timeout: 120_000 }),
    }).trim()
  } catch {
    // The child output can contain a remote URL, identity, token or product data.
    throw new Error(file + ' failed during ' + args[0] + '. Inspect the authorized repository or local test directly.')
  }
}

const branch = /^[a-z0-9][a-z0-9_/-]{0,90}$/i
const sha = /^[0-9a-f]{40}$/

function checkBranches(config) {
  if (!branch.test(config.base ?? '') || !/^cmo\/[a-z0-9][a-z0-9_-]{0,60}$/.test(config.head ?? '') ||
      config.base === config.head) throw new Error('Choose an explicit base and a dedicated cmo/ branch.')
}

export function prepareDraft(target, config, runner = command) {
  checkBranches(config)
  const git = (...args) => runner(target, 'git', args)
  if (git('branch', '--show-current') !== config.head || git('status', '--porcelain') !== '') {
    throw new Error('Use a clean, committed private worktree on the selected CMO branch.')
  }
  const base = git('rev-parse', '--verify', 'refs/heads/' + config.base + '^{commit}')
  const revision = git('rev-parse', 'HEAD')
  if (!sha.test(base) || !sha.test(revision) || base === revision || git('merge-base', base, revision) !== base) {
    throw new Error('Review a committed change on top of the selected local base.')
  }
  const paths = git('diff', '--name-only', base, revision).split('\n').filter(Boolean).length
  if (paths === 0) throw new Error('There is no change to preview.')
  runner(target, 'pnpm', ['test'])
  if (git('status', '--porcelain') !== '' || git('rev-parse', 'HEAD') !== revision) throw new Error('Tests changed the reviewed checkout.')
  return { status: 'preview_checks_passed', revision, baseRevision: base, filesChanged: paths }
}

export function draft(target, config, runner = command) {
  if (config.draft !== 'authorized') return { status: 'skipped_without_draft_authorization' }
  checkBranches(config)
  if (config.environment !== 'isolated-test' || !/^[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(config.repo ?? '') ||
      !sha.test(config.reviewedRevision ?? '')) throw new Error('Authorize an isolated private repository and pin the reviewed revision.')
  const title = config.draftTitle === undefined ? 'Growth experiment preview' : config.draftTitle
  const body = config.draftBody === undefined
    ? 'Review the proposed change in the diff. The pinned branch passed the local test command.\n' : config.draftBody
  if (typeof title !== 'string' || !title.trim() || /[\r\n\0]/.test(title)) {
    throw new Error('Use a non-empty, single-line draftTitle.')
  }
  if (typeof body !== 'string' || !body.trim() || body.includes('\0')) throw new Error('Use non-empty text for draftBody.')
  const git = (...args) => runner(target, 'git', args)
  const gh = (...args) => runner(target, 'gh', [...args, '--repo', 'github.com/' + config.repo])
  const remotes = ['https://github.com/' + config.repo, 'git@github.com:' + config.repo, 'ssh://git@github.com/' + config.repo]
  for (const args of [['get-url', 'origin'], ['get-url', '--push', '--all', 'origin']]) {
    const remote = git('remote', ...args).replace(/\.git$/, '')
    if (!remotes.includes(remote)) throw new Error('The checkout must use only the authorized GitHub repository as origin.')
  }
  const repo = JSON.parse(runner(target, 'gh', [
    'repo', 'view', 'github.com/' + config.repo, '--json', 'nameWithOwner,isPrivate,viewerPermission',
  ]))
  if (repo.nameWithOwner !== config.repo || repo.isPrivate !== true || !['ADMIN', 'MAINTAIN', 'WRITE'].includes(repo.viewerPermission)) {
    return { status: 'private_repository_write_permission_required' }
  }
  const review = prepareDraft(target, config, runner)
  if (review.revision !== config.reviewedRevision) throw new Error('Review the current commit before authorizing its draft.')
  const ref = 'refs/heads/' + config.base
  if (git('ls-remote', '--exit-code', 'origin', ref) !== review.baseRevision + '\t' + ref) {
    throw new Error('The remote base moved. Update the private branch and review again.')
  }
  const findPull = () => JSON.parse(gh('pr', 'list', '--head', config.head, '--base', config.base,
    '--state', 'all', '--json', 'url,isDraft,isCrossRepository,state,headRefOid'))
  const existing = findPull()
  if (existing.length) return readDraft(existing, review.revision)
  git('push', 'origin', review.revision + ':refs/heads/' + config.head)
  runner(target, 'gh', [
    'pr', 'create', '--draft', '--head', config.head, '--base', config.base,
    '--repo', 'github.com/' + config.repo, '--title', title, '--body-file', '-',
  ], body)
  return readDraft(findPull(), review.revision)
}

function readDraft(pulls, revision) {
  if (pulls.length !== 1 || pulls[0].isDraft !== true || pulls[0].state !== 'OPEN' ||
      pulls[0].isCrossRepository !== false || pulls[0].headRefOid !== revision) {
    return { status: 'draft_requires_review' }
  }
  return { status: 'draft_open', revision, url: pulls[0].url }
}

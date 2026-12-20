import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { readEvent, runCmo } from './growth/cmo.mjs'
import { draft, prepareDraft } from './growth/draft.mjs'
import { configure, diagnose } from './growth/site.mjs'

const testHost = 'preview.example.org'
const authorization = {
  decision: 'authorize', domain: testHost, siteKey: 's_local_fixture', cookieless: 'true',
  landing: '/', events: 'draft_created,draft_exported', tagFile: 'public/starter-a7s.mjs',
}

async function fixture(t) {
  const path = await mkdtemp(join(tmpdir(), 'starter-growth-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('existing site diagnosis and setup preserve old tracking and copy through skip, interruption, retry and disable', async t => {
  const project = await fixture(t)
  const copy = '<h1>Quiet Timer</h1><script>gtag("event","draft_created")</script>'
  const home = join(project, 'index.html')
  await writeFile(home, copy)
  await writeFile(join(project, '.env'), 'UNUSED_PRIVATE_FIXTURE')
  const diagnosis = await diagnose(project)
  assert.deepEqual(diagnosis.analytics, ['Google Analytics'])
  assert.deepEqual(diagnosis.review, ['index.html'])
  assert.equal(await readFile(home, 'utf8'), copy)
  assert.equal((await configure(project, { decision: 'skip' })).status, 'skipped')
  assert.equal((await configure(project, { ...authorization, siteKey: undefined })).status, 'public_site_key_required')
  await assert.rejects(configure(project, { ...authorization, domain: 'localhost' }), /registered DNS hostname/)
  assert.deepEqual((await readdir(project)).sort(), ['.env', 'index.html'])

  await mkdir(join(project, 'public'))
  await writeFile(join(project, 'public/.starter-a7s-interrupted'), 'partial fixture')
  const first = await configure(project, authorization)
  assert.equal(first.status, 'adapter_ready_for_integration')
  assert.deepEqual(first.funnel.steps, ['page:/', 'event:draft_created', 'event:draft_exported'])
  assert.equal(first.funnel.status, 'awaiting_owner_save')
  assert.equal((await configure(project, authorization)).written, false)
  assert.equal((await configure(project, { ...authorization, domain: 'alt.example.org' })).status, 'existing_configuration_requires_review')
  assert.equal(await readFile(home, 'utf8'), copy)

  const adapterPath = join(project, authorization.tagFile)
  const adapter = await readFile(adapterPath, 'utf8')
  const simulate = (hostname, configured = adapter) => {
    const scripts = []
    const context = {
      location: { protocol: 'https:', hostname },
      document: {
        querySelector: () => null,
        createElement: () => ({ dataset: {}, addEventListener() {} }),
        head: { append: script => scripts.push(script) },
      },
      window: {},
    }
    const api = runInNewContext(configured.replaceAll('export function', 'function') + '\n;({ start, track })', context)
    return { api, scripts, window: context.window }
  }
  const denied = simulate(testHost)
  assert.equal(denied.api.start(false), false)
  assert.equal(denied.scripts.length, 0)
  const alias = simulate('other.example.org')
  assert.equal(alias.api.start(true), false)
  assert.equal(alias.scripts.length, 0)
  const browser = simulate(testHost)
  assert.equal(browser.api.start(true), true)
  assert.equal(browser.api.start(true), true)
  assert.equal(browser.scripts.length, 1)
  assert.equal(browser.scripts[0].dataset.cookieless, '')
  browser.api.track('draft_created', 'operation-1')
  browser.api.track('draft_created', 'operation-1')
  browser.api.track('unapproved_event', 'operation-2')
  browser.api.track('draft_created', 'operation-2')
  assert.equal(JSON.stringify(browser.window.a7s.q), '[["draft_created"],["draft_created"]]')
  const foreign = []
  browser.window.a7s = (...args) => foreign.push(args)
  browser.api.track('draft_created', 'operation-3')
  assert.equal(browser.api.start(true), false)
  assert.deepEqual(foreign, [])
  assert.equal((await configure(project, { decision: 'disable', tagFile: authorization.tagFile })).status, 'disabled')
  assert.equal(simulate(testHost, await readFile(adapterPath, 'utf8')).api.start(true), false)
  assert.equal((await configure(project, authorization)).written, true)
  await writeFile(adapterPath, adapter + '\n// Existing owner customization\n')
  assert.equal((await configure(project, authorization)).status, 'preserved_existing_file')
  assert.match(await readFile(adapterPath, 'utf8'), /Existing owner customization/)
})

test('existing A7s Analytics, consent, migration history, proxy config and symlinks are left in place', async t => {
  const project = await fixture(t)
  const code = 'window.a7s = existingConsentGate(); // owner proxy and campaign'
  await writeFile(join(project, 'app.js'), code)
  assert.equal((await configure(project, authorization)).status, 'a7s_configuration_unverified')
  assert.equal(await readFile(join(project, 'app.js'), 'utf8'), code)
  assert.deepEqual(await readdir(project), ['app.js'])
  await symlink(tmpdir(), join(project, 'public'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(configure(project, authorization), /symbolic link/)
})

test('CLI diagnoses and preserves single, duplicate, conflicting and dynamic A7s Analytics mounts beside other analytics', async t => {
  const target = await fixture(t)
  const html = join(target, 'index.html')
  const jsx = join(target, 'layout.tsx')
  const setup = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/growth.mjs', 'site', '--target', target, ...args], { encoding: 'utf8' }))
  const approve = (key = authorization.siteKey, cookieless = 'true') => setup('--decision', 'authorize', '--domain', testHost,
    '--site-key', key, '--cookieless', cookieless, '--tag-file', authorization.tagFile, '--events', authorization.events)
  const install = (key = authorization.siteKey) => '<script defer data-cookieless src="https://a7s.ai/js/a7s.js?rev=1" data-site="' + key + '"></script>'
  const original = '<head><script>window.a7s=window.a7s||function(){}</script>\n' + install() +
    '</head><h1>Product copy</h1><script>gtag("event", "draft_created");posthog.capture("draft_created")</script>'
  // A comment carries an old key, never an active tag.
  await writeFile(html, original + '\n<!-- ' + install('s_commented_fixture') + ' -->')
  await writeFile(jsx, 'window.a7s?.("draft_created")')
  const first = setup()
  assert.deepEqual(first.analytics, ['Google Analytics', 'PostHog', 'a7s'])
  assert.deepEqual(first.a7s.locations, [{ file: 'index.html', line: 2, kind: 'static' }])
  assert.equal(first.a7s.status, 'single_static_tag')
  assert.doesNotMatch(JSON.stringify(first), /s_local_fixture|s_commented_fixture/)
  assert.equal(approve().status, 'reuse_existing_a7s')
  assert.equal(approve().written, false)
  assert.deepEqual(approve('s_other_key99').fields, ['siteKey'])
  assert.deepEqual(approve(authorization.siteKey, 'false').fields, ['cookieless'])
  assert.equal(setup('--decision', 'authorize', '--domain', testHost).status, 'existing_site_key_required')
  assert.equal(setup('--decision', 'skip').written, false)

  await writeFile(jsx, 'export default <Script data-site="' + authorization.siteKey + '" src={"https://a7s.ai/js/a7s-quality.js"} />')
  const duplicate = approve()
  assert.equal(duplicate.status, 'duplicate_a7s_tags')
  assert.deepEqual(duplicate.locations.map(location => location.file), ['index.html', 'layout.tsx'])
  await writeFile(jsx, 'export default <Script data-site="' + authorization.siteKey + '" src={"https://a7s.ai/js/a7s-privacy.js"} />')
  assert.equal(approve().status, 'duplicate_a7s_tags')
  await writeFile(jsx, 'export default <Script data-site="' + authorization.siteKey + '" src={"https://a7s.ai/js/a7s-quality-privacy.js"} />')
  assert.equal(approve().status, 'duplicate_a7s_tags')
  await writeFile(jsx, 'export default <script data-site="s_other_key99" src="https://a7s.ai/js/a7s.js" />')
  assert.equal(approve().status, 'conflicting_a7s_configuration')
  const dynamic = 'export default <Script src={analyticsUrl} data-site={process.env.NEXT_PUBLIC_A7S_SITE_KEY} />'
  await writeFile(jsx, dynamic)
  assert.equal(approve().status, 'a7s_configuration_unverified')
  assert.equal(await readFile(jsx, 'utf8'), dynamic)
  assert.match(await readFile(html, 'utf8'), /Product copy/)
  assert.deepEqual((await readdir(target)).sort(), ['index.html', 'layout.tsx'])
})

test('simultaneous authorization is idempotent and an extra hand-written mount blocks an owned adapter retry', async t => {
  const target = await fixture(t)
  const path = join(target, 'index.html')
  await writeFile(path, '<h1>Existing product</h1>')
  const attempts = await Promise.all([configure(target, authorization), configure(target, authorization)])
  assert.equal(attempts.filter(attempt => attempt.written).length, 1)
  assert.ok(attempts.every(attempt => attempt.status === 'adapter_ready_for_integration'))
  const config = join(target, authorization.tagFile)
  const original = await readFile(config, 'utf8')
  await writeFile(path, '<script src="https://a7s.ai/js/a7s.js" data-site="s_second_fixture"></script>')
  const conflict = await configure(target, authorization)
  assert.equal(conflict.status, 'conflicting_a7s_configuration')
  assert.equal(conflict.written, false)
  assert.equal(await readFile(config, 'utf8'), original)
  const disabled = await configure(target, { decision: 'disable', tagFile: authorization.tagFile })
  assert.equal(disabled.a7s.status, 'single_static_tag')
  assert.match(await readFile(config, 'utf8'), /const config = null/)
})

test('new site config preserves existing settings, supports missing module, rerun and disable', async t => {
  const target = await fixture(t)
  execFileSync(process.execPath, ['scripts/create.mjs', '--target', target, '--modules', 'image'])
  assert.equal((await configure(target, authorization)).status, 'a7s_module_required')
  assert.match((await configure(target, authorization)).next, /--add a7s/)
  execFileSync(process.execPath, ['scripts/create.mjs', '--target', target, '--add', 'a7s'])
  const config = join(target, 'site.config.json')
  const original = JSON.parse(await readFile(config, 'utf8'))
  await writeFile(config, JSON.stringify({ ...original, publicAgentGuide: false, analytics: { ...original.analytics, custom: 'owned' } }))
  const configured = await configure(target, authorization)
  assert.deepEqual(configured.funnel.steps, ['page:/', 'event:demo_sample_ready', 'event:asset_download_success'])
  assert.equal((await configure(target, authorization)).written, false)
  assert.equal((await configure(target, { ...authorization, siteKey: undefined, cookieless: undefined })).status, 'configured')
  assert.equal((await configure(target, { ...authorization, siteKey: 's_unrelated_fixture' })).status, 'existing_configuration_requires_review')
  assert.deepEqual((await configure(target, { ...authorization, siteKey: 's_unrelated_fixture' })).fields, ['siteKey'])
  assert.equal((await configure(target, { decision: 'disable' })).status, 'disabled')
  const settings = JSON.parse(await readFile(config, 'utf8'))
  assert.equal(settings.analytics.enabled, false)
  assert.equal(settings.analytics.custom, 'owned')
  assert.equal(settings.publicAgentGuide, false)
})

const owner = {
  read: 'authorized', siteId: 'st_local_fixture', domain: testHost, from: '2026-12-06', to: '2026-12-10',
  minimumLandingViews: 100, targetEventsPerLandingView: 0.2,
  activation: 'demo_sample_ready', eventMeaning: 'prebuilt_sample',
}
const fakeKey = 'a7s_fixture_only'
const now = new Date('2026-12-12T01:00:00Z')

function statsFixture(requests, scenario = {}) {
  const id = scenario.siteId ?? owner.siteId
  const timezone = 'Asia/Shanghai'
  return async (url, init) => {
    assert.equal(url.origin, 'https://a7s.ai')
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer ' + fakeKey)
    requests.push(url)
    if (scenario.status) return new Response(null, { status: scenario.status, headers: { 'Retry-After': '37' } })
    if (url.pathname === '/api/sites') {
      return Response.json({ data: scenario.sites ?? [{ id, domain: scenario.domain ?? owner.domain, timezone }] })
    }
    const report = url.pathname.split('/').at(-1)
    assert.equal(url.pathname, '/api/sites/' + encodeURIComponent(id) + '/stats/' + report)
    assert.ok(['ai-readers', 'timeseries'].includes(report))
    const from = url.searchParams.get('from')
    const to = url.searchParams.get('to')
    const meta = { siteId: id, timezone, range: { from, to }, source: 'events', dailyOnly: false, ...scenario.meta?.[report] }
    if (report === 'ai-readers') {
      return Response.json({ data: [{ class: 'bot', visits: 1 }, { class: 'ai_agent', visits: 3 }], meta })
    }
    const measure = url.searchParams.get('metric')
    assert.equal(url.searchParams.get('filter'), measure === 'events' ? 'event:is:demo_sample_ready' : 'page:is:/')
    const human = measure === 'events' ? scenario.events ?? (from === '2026-12-01' ? 30 : 20) : scenario.pageviews ?? 200
    return Response.json({
      data: [{ t: from, human, ai: 0 }],
      meta,
    })
  }
}

test('CMO reads only explicit site aggregates, reviews the prior live change and explains sparse evidence', async () => {
  const requests = []
  const fetchFixture = statsFixture(requests)
  assert.equal((await runCmo({ ...owner, read: 'rejected' }, fakeKey, fetchFixture, now)).status, 'skipped_without_read_authorization')
  for (const credential of [undefined, 'a7s_sk_fixture', 'a7s_share_fixture']) {
    assert.equal((await runCmo(owner, credential, fetchFixture, now)).status, 'read_credential_required')
  }
  assert.equal(requests.length, 0)
  for (const [status, label] of [[401, 'invalid_or_expired_credential'], [403, 'site_missing_or_permission_insufficient'],
    [404, 'site_missing_or_permission_insufficient'], [429, 'rate_or_quota_limited'],
    [503, 'stats_unavailable'], [504, 'query_timeout']]) {
    const result = await runCmo(owner, fakeKey, statsFixture([], { status }), now)
    assert.equal(result.status, label)
    if (status === 429) assert.equal(result.retryAfterSeconds, 37)
  }
  assert.equal((await runCmo(owner, fakeKey, statsFixture([], { domain: 'other.example.org' }), now)).status, 'site_missing_or_permission_insufficient')
  assert.equal((await runCmo(owner, fakeKey, statsFixture([], { pageviews: 21 }), now)).status, 'insufficient_sample')
  assert.equal((await runCmo(owner, fakeKey, statsFixture([], { events: 0 }), now)).status, 'no_human_event_evidence')
  const release = { ownerConfirmed: true, date: '2026-12-04', days: 3, revision: 'f17e000' }
  assert.equal((await runCmo({ ...owner, lastRelease: { ...release, days: 10 } }, fakeKey, statsFixture([]), now)).status, 'awaiting_release_evidence')
  const report = await runCmo({ ...owner, lastRelease: release }, fakeKey, fetchFixture, now)
  assert.equal(report.releaseReview.status, 'observed_change')
  assert.equal(report.releaseReview.before.humanEventOccurrences, 30)
  assert.equal(report.releaseReview.after.humanEventOccurrences, 20)
  assert.equal(report.eventMeaning, 'prebuilt_sample')
  assert.equal(report.current.humanLandingPageviews, 200)
  assert.equal(report.eventsPerView, 0.1)
  assert.equal(report.status, 'opportunity')
  assert.equal(requests.length, 7)
  for (const value of [fakeKey, owner.siteId, owner.domain]) assert.ok(!JSON.stringify(report).includes(value))
})

test('opaque site IDs retain case and use the authorized hostname in both analytics reports', async () => {
  const config = { ...owner, siteId: 'ExampleOpaqueRef9kLwQ2aB', domain: owner.domain.toUpperCase(), event: owner.activation }
  const requests = []
  const fetchFixture = statsFixture(requests, { siteId: config.siteId, domain: owner.domain, events: 1 })
  const result = await readEvent(config, fakeKey, fetchFixture)
  assert.equal(result.status, 'read')
  assert.equal(result.humanEventOccurrences, 1)
  assert.equal(result.otherBotVisits, 1)
  assert.deepEqual(requests.map(url => url.pathname), [
    '/api/sites', '/api/sites/ExampleOpaqueRef9kLwQ2aB/stats/timeseries', '/api/sites/ExampleOpaqueRef9kLwQ2aB/stats/ai-readers',
  ])
  assert.equal(requests[1].searchParams.get('filter'), 'event:is:' + config.event)
  const proposal = await runCmo(config, fakeKey, fetchFixture, now)
  assert.equal(proposal.status, 'opportunity')
  assert.equal(proposal.current.humanEventOccurrences, 1)
  assert.ok(!JSON.stringify([result, proposal]).includes(config.siteId))

  const safeSegment = 'Example.Ref~variant-1'
  const safeRead = await readEvent({ ...config, siteId: safeSegment }, fakeKey, statsFixture([], { siteId: safeSegment }))
  assert.equal(safeRead.status, 'read')
})

test('site resolution refuses malformed path segments and ambiguous or mismatched authorized registrations', async () => {
  const config = { ...owner, siteId: 'LocalExactRef', event: owner.activation }
  for (const siteId of [undefined, 123, '', '.', '..', 'LocalExactRef\n', 'LocalExactRef/next', 'LocalExactRef\\next',
    'LocalExactRef%2Fnext', '%2e%2e', 'LocalExactRef?name=x', 'LocalExactRef#fragment', ' LocalExactRef']) {
    const requests = []
    assert.equal((await readEvent({ ...config, siteId }, fakeKey, statsFixture(requests))).status, 'invalid_site_id')
    assert.equal(requests.length, 0)
  }
  const site = { id: config.siteId, domain: config.domain, timezone: 'Asia/Shanghai' }
  for (const sites of [[site, site], [site, { ...site, id: 'OtherRef' }],
    [site, { ...site, domain: 'other.example.org' }], [{ ...site, id: 'localexactref' }],
    [{ ...site, domain: 'other.example.org' }], [{ ...site, domain: null }]]) {
    const requests = []
    const result = await readEvent(config, fakeKey, statsFixture(requests, { sites }))
    assert.equal(result.status, 'site_missing_or_permission_insufficient')
    assert.deepEqual(requests.map(url => url.pathname), ['/api/sites'])
  }
})

test('wrong site, range or timezone metadata and archived totals are rejected for both reports', async () => {
  const config = { ...owner, event: owner.activation }
  for (const endpoint of ['timeseries', 'ai-readers']) {
    for (const [meta, status] of [
      [{ siteId: 'AnotherRef' }, 'unexpected_response'],
      [{ range: { from: owner.from, to: '2026-12-09' } }, 'unexpected_response'],
      [{ timezone: 'UTC' }, 'unexpected_response'],
      [{ dailyOnly: true }, 'raw_events_unavailable'],
      [{ source: 'daily' }, 'raw_events_unavailable'],
    ]) {
      const requests = []
      const result = await readEvent(config, fakeKey, statsFixture(requests, { meta: { [endpoint]: meta } }))
      assert.equal(result.status, status)
      assert.equal(requests.at(-1).pathname, '/api/sites/st_local_fixture/stats/' + endpoint)
      assert.equal(result.humanEventOccurrences, undefined)
      assert.equal(result.otherBotVisits, undefined)
    }
  }
})

test('readback reports event occurrences independently from filtered bot visits and installation state', async () => {
  const result = await readEvent({ ...owner, event: owner.activation }, fakeKey, statsFixture([], { events: 0 }))
  assert.deepEqual(result, {
    status: 'read', source: 'a7s_stats_api', from: owner.from, to: owner.to,
    eventMeaning: 'prebuilt_sample', cacheWindowSeconds: 30,
    humanEventOccurrences: 0, aiEventOccurrences: 0, otherBotVisits: 1,
    installStatus: 'unverified_by_this_query',
  })
})

test('local fixture previews a CTA experiment, checks it and resumes a simulated draft after interrupted create', async t => {
  const opportunity = await runCmo(owner, fakeKey, statsFixture([]), now)
  assert.equal(opportunity.status, 'opportunity')
  assert.ok(opportunity.eventsPerView < opportunity.goal)
  const root = await fixture(t)
  const project = join(root, 'project')
  const remote = join(root, 'remote')
  await mkdir(project)
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(root, 'init', '--bare', remote)
  git(project, 'init', '-b', 'isolated')
  git(project, 'config', 'user.name', 'Synthetic fixture')
  git(project, 'config', 'user.email', 'fixture@example.org')
  git(project, 'remote', 'add', 'origin', remote)
  await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'growth-fixture', scripts: { test: 'node --test' } }))
  const intro = '<main><h1>Quiet Timer</h1><p>A simple focus timer.</p>'
  const cta = '<a href="#trial">Try the sample</a>'
  await writeFile(join(project, 'index.html'), intro + '<p>Details</p>' + cta + '</main>')
  git(project, 'add', '.')
  git(project, 'commit', '-m', 'Old site copy')
  git(project, 'push', 'origin', 'isolated')
  git(project, 'switch', '-c', 'cmo/sample-cta')
  await writeFile(join(project, 'index.html'), intro + cta + '<p>Details</p></main>')
  await writeFile(join(project, 'cta.test.mjs'),
    'import assert from "node:assert/strict"; import fs from "node:fs"; import test from "node:test";\n' +
    'test("sample CTA is before the details", () => assert.match(fs.readFileSync("index.html", "utf8"), /Quiet Timer.*Try the sample.*Details/));\n')
  git(project, 'add', '.')
  git(project, 'commit', '-m', 'Move sample CTA near the product description')
  const config = { base: 'isolated', head: 'cmo/sample-cta', repo: 'fixtures/starter-private', environment: 'isolated-test' }
  const review = prepareDraft(project, config)
  assert.equal(review.status, 'preview_checks_passed')
  assert.equal(review.filesChanged, 2)
  assert.match(git(project, 'diff', 'isolated...HEAD', '--', 'index.html'), /<\/p><a href="#trial">Try the sample/)

  let pulls = []
  let creates = 0
  let pushes = 0
  const commands = []
  let isPrivate = false
  let viewerPermission = 'WRITE'
  const draftTitle = '[Internal acceptance · synthetic data · do not deploy] Sample CTA'
  const draftBody = 'Internal acceptance only. Synthetic data. Do not deploy.\n\nLocal preview and tests passed.\n'
  function runner(cwd, file, args, input) {
    commands.push([file, ...args.slice(0, 2)])
    if (file === 'git' && args[0] === 'remote') return 'https://github.com/' + config.repo + '.git'
    if (file === 'git' && args[0] === 'push') pushes++
    if (file !== 'gh') return execFileSync(file, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    if (args[0] === 'repo') return JSON.stringify({ nameWithOwner: config.repo, isPrivate, viewerPermission })
    if (args[1] === 'list') {
      assert.equal(args[args.indexOf('--state') + 1], 'all')
      return JSON.stringify(pulls)
    }
    assert.equal(args[1], 'create')
    assert.ok(args.includes('--draft'))
    assert.equal(args[args.indexOf('--title') + 1], draftTitle)
    assert.equal(args[args.indexOf('--body-file') + 1], '-')
    assert.equal(input, draftBody)
    creates++
    pulls = [{ state: 'OPEN', isDraft: true, isCrossRepository: false, headRefOid: review.revision, url: 'https://example.org/simulated-draft/1' }]
    throw new Error('Simulated connection loss after creating draft')
  }
  assert.equal(draft(project, config, runner).status, 'skipped_without_draft_authorization')
  assert.deepEqual(commands, [])
  const authorized = { ...config, draft: 'authorized', reviewedRevision: review.revision, draftTitle, draftBody }
  assert.throws(() => draft(project, { ...authorized, draftTitle: 'Title\nsecond line' }, runner), /single-line draftTitle/)
  assert.throws(() => draft(project, { ...authorized, draftBody: 1 }, runner), /text for draftBody/)
  assert.deepEqual(commands, [])
  assert.equal(draft(project, authorized, runner).status, 'private_repository_write_permission_required')
  isPrivate = true
  viewerPermission = 'READ'
  assert.equal(draft(project, authorized, runner).status, 'private_repository_write_permission_required')
  viewerPermission = 'WRITE'
  assert.throws(() => draft(project, authorized, runner), /Simulated connection loss/)
  const result = draft(project, authorized, runner)
  assert.equal(result.status, 'draft_open')
  assert.equal(result.revision, git(remote, 'rev-parse', 'refs/heads/cmo/sample-cta'))
  assert.equal(review.baseRevision, git(remote, 'rev-parse', 'refs/heads/isolated'))
  const retryWithNewCopy = draft(project, { ...authorized, draftTitle: 'This must not reopen another draft' }, runner)
  assert.equal(retryWithNewCopy.url, result.url)
  pulls[0].state = 'CLOSED'
  assert.equal(draft(project, authorized, runner).status, 'draft_requires_review')
  assert.equal(creates, 1)
  assert.equal(pushes, 1)
})

test('mixed and legacy traffic stays out of real completion across readback, release review and CMO suggestions', async () => {
  const liveName = 'studio_render_completed'
  const deliveryName = 'asset_download_success'
  const goal = { ...owner, activation: liveName, eventMeaning: 'real_completion',
    realCompletion: { ownerVerified: true, verifiedFrom: '2026-12-01' } }
  const release = { ownerConfirmed: true, date: '2026-12-04', days: 3, revision: 'f17e000' }
  const requests = []
  const rows = [
    { name: owner.activation, props: { mode: 'demo' }, before: 40, after: 55 },
    { name: deliveryName, props: { mode: 'demo' }, before: 30, after: 33 },
    { name: liveName, props: {}, before: 80, after: 85 },
    { name: liveName, props: { mode: 'demo' }, before: 100, after: 100 },
    { name: liveName, props: { real_completion_v1: true, mode: 'demo' }, before: 50, after: 50 },
    { name: 'unrelated_generation', props: { real_completion_v1: true }, before: 200, after: 200 },
    { name: liveName, props: { real_completion_v1: true }, before: 8, after: 10 },
  ]
  function mixedStats(url) {
    requests.push(url)
    if (url.pathname === '/api/sites') return Response.json({ data: [
      { id: owner.siteId, domain: owner.domain, timezone: 'Asia/Shanghai' },
      { id: 'st_other', domain: 'other.example.org', timezone: 'Asia/Shanghai' },
    ] })
    assert.match(url.pathname, /\/st_local_fixture\/stats\//)
    const filters = url.searchParams.getAll('filter')
    const from = url.searchParams.get('from')
    const to = url.searchParams.get('to')
    const rowsInQuery = rows.filter(row => filters.every(filter => {
      const [dimension, operator, value] = filter.split(':')
      if (dimension === 'event') return row.name === value
      if (dimension === 'prop_key') return Object.hasOwn(row.props, value) === (operator === 'is')
      return dimension === 'page'
    }))
    const human = url.searchParams.get('metric') === 'pageviews' ? 200 :
      rowsInQuery.reduce((sum, row) => sum + (from === '2026-12-01' ? row.before : row.after), 0)
    const meta = { siteId: owner.siteId, timezone: 'Asia/Shanghai', range: { from, to }, source: 'events', dailyOnly: false }
    if (url.pathname.endsWith('/ai-readers')) {
      return Response.json({ data: filters.includes('prop_key:is:real_completion_v1') ? [{ class: 'bot', visits: 2 }] : [], meta })
    }
    return Response.json({ data: [{ t: from, human, ai: 0 }], meta })
  }

  for (const event of [owner.activation, deliveryName]) {
    await assert.rejects(runCmo({ ...goal, activation: event }, fakeKey, mixedStats, now), /actual purpose/)
    await assert.rejects(readEvent({ ...goal, event }, fakeKey, mixedStats), /actual purpose/)
  }
  await assert.rejects(runCmo({ ...goal, realCompletion: undefined }, fakeKey, mixedStats, now), /dedicated live success handler/)
  assert.equal((await readEvent({ ...goal, event: liveName, from: '2026-11-30' }, fakeKey, mixedStats)).status, 'real_completion_provenance_unverified')
  assert.equal(requests.length, 0)

  const live = await runCmo({ ...goal, lastRelease: release }, fakeKey, mixedStats, now)
  assert.equal(live.status, 'opportunity')
  assert.equal(live.current.humanEventOccurrences, 10)
  assert.equal(live.releaseReview.before.humanEventOccurrences, 8)
  assert.equal(live.releaseReview.before.eventMeaning, 'real_completion')
  assert.equal(live.releaseReview.after.humanEventOccurrences, 10)
  assert.match(live.metric, /confirmed live completion/)
  assert.match(live.proposal, /verified live generation/)
  assert.equal(requests.filter(url => url.searchParams.has('metric', 'events')).length, 3)
  for (const url of requests.filter(url => url.searchParams.has('metric', 'events'))) {
    assert.deepEqual(url.searchParams.getAll('filter'), [
      'event:is:' + liveName, 'prop_key:is:real_completion_v1', 'prop_key:is_not:mode',
    ])
  }
  const before = requests.length
  const legacyRelease = await runCmo({ ...goal, lastRelease: release,
    realCompletion: { ownerVerified: true, verifiedFrom: '2026-12-02' } }, fakeKey, mixedStats, now)
  assert.equal(legacyRelease.status, 'awaiting_release_evidence')
  assert.equal(legacyRelease.releaseReview.status, 'real_completion_provenance_unverified')
  assert.equal(requests.length, before + 1) // Only matched the authorized site.

  const read = await readEvent({ ...goal, event: liveName }, fakeKey, mixedStats)
  assert.equal(read.eventMeaning, 'real_completion')
  assert.equal(read.humanEventOccurrences, 10)
  assert.equal(read.otherBotVisits, 2)
  const legacy = await readEvent({ ...owner, event: liveName, eventMeaning: undefined }, fakeKey, mixedStats)
  assert.equal(legacy.eventMeaning, 'unclassified')
  assert.equal(legacy.humanEventOccurrences, 245)
  const refused = await runCmo(goal, fakeKey, url => url.searchParams.has('metric', 'events')
    ? new Response(null, { status: 400 }) : mixedStats(url), now)
  assert.equal(refused.status, 'real_completion_query_refused_check_provenance_and_raw_retention')

  const sample = await runCmo(owner, fakeKey, mixedStats, now)
  assert.equal(sample.current.humanEventOccurrences, 55)
  assert.match(sample.metric, /prebuilt sample/)
  const delivery = await runCmo({ ...owner, activation: deliveryName, eventMeaning: 'asset_delivery' }, fakeKey, mixedStats, now)
  assert.equal(delivery.current.humanEventOccurrences, 33)
  assert.match(delivery.metric, /asset delivery/)
  assert.match(delivery.proposal, /export controls/)
  const deliveryRead = await readEvent({ ...owner, event: deliveryName, eventMeaning: undefined }, fakeKey, mixedStats)
  assert.equal(deliveryRead.eventMeaning, 'asset_delivery')
  assert.equal(deliveryRead.humanEventOccurrences, 33)
})

test('CMO combines Site Admin MCP operational health, escalates goal_met on backend faults, blocks domain/key leaks, and draft strips FREESTACK_ADMIN_AGENT_KEY', async t => {
  const fakeStatsKey = 'a7s_local_fixture_key'
  const fakeAdminKey = 'fs_adm_' + 'A'.repeat(43)
  const now = new Date('2026-12-10T10:00:00Z')
  const baseConfig = {
    read: 'authorized',
    domain: testHost,
    siteId: 'st_tri_loop',
    landing: '/',
    activation: 'demo_sample_ready',
    from: '2026-12-01',
    to: '2026-12-07',
    minimumLandingViews: 100,
    targetEventsPerLandingView: 0.2,
    siteAdmin: {
      read: 'authorized',
      endpoint: `https://${testHost}/api/owner/agent/mcp`,
    },
  }

  let mcpCalls = 0
  let healthPayload = {
    orders: { total: 20, paid: 18, failed: 1, refunded: 0, paidRate: 0.9, failureRate: 0.05 },
    reviews: { openRefundReviews: 0, openExceptionReviews: 0, activePeriodConflicts: 0 },
    media: { totalJobs: 40, succeededJobs: 39, failedJobs: 1, needsReviewJobs: 0, failureRate: 0.025 },
    waitlist: { newSubscribers: 12 },
  }

  function combinedFetch(url, init = {}) {
    const u = url instanceof URL ? url : new URL(String(url))
    if (u.hostname === 'a7s.ai') {
      if (u.pathname === '/api/sites') {
        return Response.json({ data: [{ id: baseConfig.siteId, domain: testHost, timezone: 'UTC' }] })
      }
      const from = u.searchParams.get('from')
      const to = u.searchParams.get('to')
      const metric = u.searchParams.get('metric')
      const human = metric === 'pageviews' ? 200 : 60 // 60/200 = 0.30 >= 0.20 (goal_met)
      return Response.json({
        data: [{ t: from, human, ai: 0 }],
        meta: { siteId: baseConfig.siteId, timezone: 'UTC', range: { from, to }, source: 'events', dailyOnly: false },
      })
    }
    assert.equal(u.href, `https://${testHost}/api/owner/agent/mcp`)
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, `Bearer ${fakeAdminKey}`)
    const body = JSON.parse(init.body)
    assert.equal(body.method, 'tools/call')
    assert.equal(body.params.name, 'analytics_ops_health_get')
    assert.deepEqual(body.params.arguments, { input: { from: '2026-12-01', to: '2026-12-07' } })
    mcpCalls += 1
    return Response.json({
      jsonrpc: '2.0',
      id: body.id,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, data: healthPayload }) }],
        structuredContent: { ok: true, data: healthPayload },
      },
    })
  }

  // 1. Cross-domain endpoint or non-HTTPS endpoint must be rejected before any network call.
  await assert.rejects(
    runCmo(
      { ...baseConfig, siteAdmin: { read: 'authorized', endpoint: 'https://evil.example.org/api/owner/agent/mcp' } },
      fakeStatsKey,
      combinedFetch,
      now,
      { adminAgentKey: fakeAdminKey },
    ),
    /matching config\.domain/,
  )
  await assert.rejects(
    runCmo(
      { ...baseConfig, siteAdmin: { read: 'authorized', endpoint: `http://${testHost}/api/owner/agent/mcp` } },
      fakeStatsKey,
      combinedFetch,
      now,
      { adminAgentKey: fakeAdminKey },
    ),
    /https:/,
  )
  await assert.rejects(
    runCmo(
      { ...baseConfig, siteAdmin: { read: 'authorized', endpoint: `https://${testHost}:8443/api/owner/agent/mcp` } },
      fakeStatsKey,
      combinedFetch,
      now,
      { adminAgentKey: fakeAdminKey },
    ),
    /default HTTPS port/,
  )

  // 2. Missing or wrong-prefix admin key fails closed before network.
  const missingKeyRes = await runCmo(baseConfig, fakeStatsKey, combinedFetch, now, { adminAgentKey: 'a7s_wrong_key' })
  assert.equal(missingKeyRes.status, 'site_admin_credential_required')
  assert.equal(mcpCalls, 0)

  // 3. Healthy backend keeps status=goal_met and attaches sanitized siteHealth with zero secret/domain leakage.
  const healthy = await runCmo(baseConfig, fakeStatsKey, combinedFetch, now, { adminAgentKey: fakeAdminKey })
  assert.equal(healthy.status, 'goal_met')
  assert.equal(healthy.siteHealth.status, 'ok')
  assert.equal(healthy.siteHealth.orders.paid, 18)
  assert.deepEqual(healthy.siteHealth.diagnostics, [])
  const serializedHealthy = JSON.stringify(healthy)
  for (const sensitive of [fakeAdminKey, fakeStatsKey, testHost, baseConfig.siteId, '/api/owner/agent/mcp']) {
    assert.equal(serializedHealthy.includes(sensitive), false, `Output must never leak ${sensitive}`)
  }

  // 4. Severe media failure spike + unresolved refund reviews escalate goal_met -> operational_risk.
  healthPayload = {
    orders: { total: 20, paid: 10, failed: 8, refunded: 3, paidRate: 0.5, failureRate: 0.4 },
    reviews: { openRefundReviews: 2, openExceptionReviews: 1, activePeriodConflicts: 0 },
    media: { totalJobs: 20, succeededJobs: 12, failedJobs: 6, needsReviewJobs: 2, failureRate: 0.4 },
    waitlist: { newSubscribers: 3 },
  }
  const risky = await runCmo(baseConfig, fakeStatsKey, combinedFetch, now, { adminAgentKey: fakeAdminKey })
  assert.equal(risky.status, 'operational_risk')
  const diagCodes = risky.siteHealth.diagnostics.map(d => d.code)
  assert.ok(diagCodes.includes('media_failure_spike'))
  assert.ok(diagCodes.includes('refund_or_billing_anomaly'))
  assert.ok(diagCodes.includes('checkout_failure_elevated'))
  assert.match(risky.proposal, /generation reliability/i)

  // 5. draft.mjs subprocess env isolation must strip FREESTACK_ADMIN_AGENT_KEY so child git/pnpm processes never read it.
  const repoDir = await fixture(t)
  const prevAdminKey = process.env.FREESTACK_ADMIN_AGENT_KEY
  const prevCustomToken = process.env.A7S_CUSTOM_SECRET
  process.env.FREESTACK_ADMIN_AGENT_KEY = fakeAdminKey
  process.env.A7S_CUSTOM_SECRET = 'secret-should-not-leak'
  t.after(() => {
    if (prevAdminKey === undefined) delete process.env.FREESTACK_ADMIN_AGENT_KEY
    else process.env.FREESTACK_ADMIN_AGENT_KEY = prevAdminKey
    if (prevCustomToken === undefined) delete process.env.A7S_CUSTOM_SECRET
    else process.env.A7S_CUSTOM_SECRET = prevCustomToken
  })

  // Create a minimal clean git repository with a cmo/ branch and a test script that asserts stripped env vars.
  const git = (...args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.test')
  git('config', 'user.name', 'Test Runner')
  await writeFile(
    join(repoDir, 'package.json'),
    JSON.stringify({
      name: 'cmo-env-check',
      scripts: {
        test: 'node -e "if (process.env.FREESTACK_ADMIN_AGENT_KEY || process.env.A7S_CUSTOM_SECRET) process.exit(42)"',
      },
    }),
  )
  git('add', '.')
  git('commit', '-m', 'init')
  git('checkout', '-b', 'cmo/test-strip')
  await writeFile(join(repoDir, 'README.md'), '# test\n')
  git('add', 'README.md')
  git('commit', '-m', 'proposal')
  const preview = prepareDraft(repoDir, { base: 'main', head: 'cmo/test-strip' })
  assert.equal(preview.status, 'preview_checks_passed')
})

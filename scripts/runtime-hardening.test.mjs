import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = join(root, '.scratch')

async function fixture(t) {
  await mkdir(scratch, { recursive: true })
  const dir = await mkdtemp(join(scratch, 'runtime-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function create(target, ...args) {
  return execFileSync(process.execPath, [join(root, 'scripts/create.mjs'), '--target', target, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

test('template core runtime hardening unit suite passes directly', () => {
  execFileSync(
    process.execPath,
    [
      '--import',
      './tests/media/ts-resolution.mjs',
      '--test',
      './tests/media/runtime-hardening.mjs',
    ],
    { cwd: join(root, 'template'), stdio: 'pipe' },
  )
})

async function ciDeployStep(target) {
  const workflow = (await readFile(join(target, '.github/workflows/ci.yml'), 'utf8')).replaceAll('\r\n', '\n')
  const envBlock = workflow.match(/^    env:\n((?:      .+\n)+)    steps:/m)?.[1]
  assert.ok(envBlock, 'Missing job environment')
  const env = Object.fromEntries(envBlock.trimEnd().split('\n').map(line => {
    const entry = line.match(/^      (\w+): '([^']*)'$/)
    assert.ok(entry, 'Unexpected job environment entry: ' + line)
    return entry.slice(1)
  }))
  // Capture the complete literal block up to the next YAML field or step.
  const block = workflow.match(/^      - name: Cloudflare deployment dry-run check\n        run: \|\n((?:          .*(?:\n|$)|\n)+)/m)?.[1]
  assert.ok(block, 'Missing deployment dry-run step')
  return { env, script: block.replace(/^          /gm, '') }
}

const ubuntuShell = { skip: process.platform === 'win32' && 'The Ubuntu workflow requires Bash' }

test('generated CI enables test Commerce only for account-authenticated admin dry runs', ubuntuShell, async t => {
  const target = await fixture(t)
  create(target, '--name', 'admin-check', '--modules', 'marketing,commerce,a7s')
  const { env, script } = await ciDeployStep(target)
  const path = join(target, 'site.config.json')
  const site = JSON.parse(await readFile(path, 'utf8'))
  async function bindings(analyticsAdmin, media, overrides = {}) {
    await writeFile(path, JSON.stringify({ ...site, analyticsAdmin, media }))
    // Exercise the workflow's shell with a stand-in for pnpm, without building or deploying.
    return execFileSync('bash', ['-ec', `
      pnpm() {
        test "$*" = 'run deploy:check'
        echo "$STARTER_COMMERCE_ACTIVE|$STARTER_COMMERCE_MODE|$STARTER_COMMERCE_ORIGIN"
      }
      ${script}
    `], { cwd: target, env: { PATH: process.env.PATH, ...env, ...overrides }, encoding: 'utf8' }).trim()
  }
  const account = { enabled: true, auth: 'account', read: false }
  const example = 'true|test|https://admin-check.example.workers.dev'
  const callbackOrigin = 'https://admin-check.team.workers.dev'
  const media = { enabled: true, units: { image: 1 }, callbackOrigin }
  assert.equal(await bindings(), 'false||')
  assert.equal(await bindings({ enabled: false, auth: 'account' }), 'false||')
  assert.equal(await bindings({ enabled: true, auth: 'access' }), 'false||')
  assert.equal(await bindings(account), example)
  assert.equal(await bindings(account, { ...media, enabled: false }), example)
  assert.equal(await bindings(account, { ...media, ownerMode: true }), example)
  assert.equal(await bindings(account, { ...media, units: { 'agent-api': 1 } }), example)
  assert.equal(await bindings(account, media), 'true|test|' + callbackOrigin)
  assert.equal(await bindings(account, undefined, { STARTER_COMMERCE_ORIGIN: callbackOrigin }), 'true|test|' + callbackOrigin)
})

test('generated CI dry run checks explicit and inferred media callback origins', ubuntuShell, async t => {
  const target = await fixture(t)
  create(target, '--name', 'admin-check', '--modules', 'marketing,commerce,a7s,image,media,agent-api')
  const { env, script } = await ciDeployStep(target)
  const path = join(target, 'site.config.json')
  const site = JSON.parse(await readFile(path, 'utf8'))
  site.analyticsAdmin = { enabled: true, auth: 'account', read: false }
  site.media = { ...site.media, enabled: true, units: { image: 1 } }
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('STARTER_')))
  execFileSync('pnpm', ['install', '--frozen-lockfile'], { cwd: target, env: clean, stdio: 'pipe' })
  async function dryRun(callbackOrigin, explicit) {
    await writeFile(path, JSON.stringify({ ...site, media: { ...site.media, callbackOrigin } }))
    const vars = { ...clean, ...env }
    if (explicit !== undefined) vars.STARTER_COMMERCE_ORIGIN = explicit
    const result = spawnSync('bash', ['-ec', script], { cwd: target, env: vars, encoding: 'utf8' })
    if (result.error) throw result.error
    return { status: result.status, output: result.stdout + result.stderr }
  }
  const team = 'https://admin-check.team.workers.dev'
  for (const explicit of [team, undefined]) {
    const result = await dryRun(team, explicit)
    assert.equal(result.status, 0, result.output)
    assert.match(result.output, /Build and cf deploy --dry-run passed/)
  }
  for (const [callback, explicit, error] of [
    [team, 'https://admin-check.other.workers.dev', /Match media\.callbackOrigin/],
    [undefined, undefined, /Match media\.callbackOrigin/],
    ['https://example.org', undefined, /Use the exact HTTPS workers\.dev origin/],
    [team, 'http://admin-check.team.workers.dev', /Match media\.callbackOrigin/],
  ]) {
    const result = await dryRun(callback, explicit)
    assert.notEqual(result.status, 0, result.output)
    assert.match(result.output, error)
  }
})

test('marketing module generates cleanly, supports brief inference, and preserves custom homepage on incremental --add', async t => {
  const dir = await fixture(t)
  const target = join(dir, 'app')
  const brief = join(dir, 'wish.md')

  // Brief inference for Chinese and English marketing wishes
  await writeFile(brief, '做一个 AI 海报工具，带官网落地页、定价页、博客和候补名单。')
  const zhPlan = JSON.parse(create(target, '--brief', brief, '--plan'))
  assert.ok(zhPlan.modules.includes('image'))
  assert.ok(zhPlan.modules.includes('marketing'))

  await writeFile(brief, 'Build an image tool with a landing page, pricing page, changelog, and waitlist.')
  const enPlan = JSON.parse(create(target, '--brief', brief, '--plan'))
  assert.ok(enPlan.modules.includes('image'))
  assert.ok(enPlan.modules.includes('marketing'))

  await writeFile(brief, 'Build an image tool without marketing or blog.')
  const excludedPlan = JSON.parse(create(target, '--brief', brief, '--plan'))
  assert.ok(!excludedPlan.modules.includes('marketing'))

  // Minimal site -> customize homepage -> incremental --add marketing
  create(target, '--modules', 'image')
  const starterMeta = JSON.parse(await readFile(join(target, 'starter.json'), 'utf8'))
  assert.equal(starterMeta.generator, 'freestack')
  assert.ok(existsSync(join(target, '.github/workflows/ci.yml')))
  assert.ok(existsSync(join(target, 'biome.json')))
  assert.ok(existsSync(join(target, '.dev.vars.example')))
  assert.ok(existsSync(join(target, 'AGENTS.md')))
  assert.ok(existsSync(join(target, 'CLAUDE.md')))
  assert.equal(existsSync(join(target, 'media/acceptance.md')), false)

  const homePath = join(target, 'src/routes/index.tsx')
  const customHome = '// Custom homepage owned by the product team\nexport const custom = true\n'
  await writeFile(homePath, customHome)

  create(target, '--add', 'marketing')
  assert.equal(await readFile(homePath, 'utf8'), customHome)
  for (const rel of [
    'src/routes/landing.tsx',
    'src/routes/pricing.tsx',
    'src/routes/blog.index.tsx',
    'src/routes/blog.$slug.tsx',
    'src/routes/changelog.tsx',
    'src/routes/waitlist.tsx',
    'src/marketing/waitlist-api.ts',
    'src/features/installed/marketing.ts',
    'tests/marketing/contracts.mjs',
  ]) {
    assert.ok(existsSync(join(target, rel)), 'Expected generated file: ' + rel)
  }

  const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
  assert.ok(pkg.scripts['test:marketing'])
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.author, 'AIPMAndy')

  // Run marketing module unit tests inside the generated project
  execFileSync(
    process.execPath,
    [
      '--import',
      './tests/media/ts-resolution.mjs',
      '--test',
      './tests/marketing/contracts.mjs',
    ],
    { cwd: target, stdio: 'pipe' },
  )

  // Idempotent second run writes 0 files
  assert.equal(JSON.parse(create(target, '--add', 'marketing')).written, 0)
})

test('sandbox module generates cleanly, supports brief inference, preserves custom homepage, and passes contracts', async t => {
  const dir = await fixture(t)
  const target = join(dir, 'agent-app')
  const brief = join(dir, 'wish.md')

  await writeFile(brief, 'Build an AI coding agent with an isolated code interpreter sandbox.')
  const plan = JSON.parse(create(target, '--brief', brief, '--plan'))
  assert.ok(plan.modules.includes('sandbox'))

  await writeFile(brief, 'Build a writing tool without sandbox.')
  const excluded = JSON.parse(create(target, '--brief', brief, '--plan'))
  assert.ok(!excluded.modules.includes('sandbox'))

  // P2-01: Symmetric Chinese & English sandbox inclusion/exclusion synonyms
  for (const [text, expectSandbox] of [
    ['做个图片工具，不要代码沙箱', false],
    ['做个图片工具，不要隔离执行', false],
    ['A simple image tool without isolated execution', false],
    ['A simple image tool without sandbox', false],
    ['做个图片工具，要沙箱', true],
  ]) {
    await writeFile(brief, text)
    const p = JSON.parse(create(target, '--brief', brief, '--plan'))
    assert.ok(p.modules.includes('image'), `expected image for: ${text}`)
    assert.equal(p.modules.includes('sandbox'), expectSandbox, `unexpected sandbox=${!expectSandbox} for: ${text}`)
  }

  create(target, '--modules', 'image')
  const homePath = join(target, 'src/routes/index.tsx')
  const customHome = '// Custom agent home\nexport const customAgent = true\n'
  await writeFile(homePath, customHome)

  create(target, '--add', 'sandbox')
  assert.equal(await readFile(homePath, 'utf8'), customHome)
  for (const rel of [
    'src/sandbox/contracts.ts',
    'src/sandbox/executors.ts',
    'src/sandbox/index.ts',
    'sandbox/runner-do.example.ts',
    'sandbox/setup.md',
    'sandbox/setup.zh-CN.md',
    'tests/sandbox/contracts.mjs',
    'src/features/installed/sandbox.ts',
  ]) {
    assert.ok(existsSync(join(target, rel)), 'Expected generated sandbox file: ' + rel)
  }

  const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
  assert.ok(pkg.scripts['test:sandbox'])

  execFileSync(
    process.execPath,
    [
      '--import',
      './tests/media/ts-resolution.mjs',
      '--test',
      './tests/sandbox/contracts.mjs',
    ],
    { cwd: target, stdio: 'pipe' },
  )

  assert.equal(JSON.parse(create(target, '--add', 'sandbox')).written, 0)
})

test('generator silently supports upgrading legacy a7s-builder/a7s-starter projects while emitting freestack for new ones', async t => {
  const dir = await fixture(t)
  const legacy = join(dir, 'legacy')
  create(legacy, '--modules', 'image')
  const markerPath = join(legacy, 'starter.json')
  const marker = JSON.parse(await readFile(markerPath, 'utf8'))
  marker.generator = 'a7s-starter'
  await writeFile(markerPath, JSON.stringify(marker, null, 2) + '\n')

  const result = JSON.parse(create(legacy, '--add', 'marketing'))
  assert.ok(result.written > 0)
  assert.ok(existsSync(join(legacy, 'src/routes/pricing.tsx')))
})

test('root package metadata, LICENSE, and THIRD_PARTY_NOTICES are complete and brand-clean', async () => {
  const rootPkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.match(rootPkg.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/)
  assert.equal(rootPkg.license, 'MIT')
  assert.equal(rootPkg.author, 'AIPMAndy')
  assert.equal(rootPkg.homepage, 'https://github.com/AIPMAndy/FreeStack')
  assert.match(rootPkg.repository.url, /github\.com\/AIPMAndy\/FreeStack/)
  assert.equal(rootPkg.engines.node, '>=24.0.0')

  const templatePkg = JSON.parse(await readFile(join(root, 'template/package.json'), 'utf8'))
  assert.equal(templatePkg.version, rootPkg.version)
  assert.equal(templatePkg.engines.node, '>=24.0.0')

  const templateStarter = JSON.parse(await readFile(join(root, 'template/starter.json'), 'utf8'))
  assert.equal(templateStarter.version, rootPkg.version)
  const templateMeta = await readFile(join(root, 'template/src/starter-meta.ts'), 'utf8')
  assert.ok(templateMeta.includes(`version: '${rootPkg.version}'`))

  const license = await readFile(join(root, 'LICENSE'), 'utf8')
  assert.match(license, /Copyright \(c\) 2026 A7s AI/)

  const notices = await readFile(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  for (const needle of ['SIL Open Font License 1.1', 'Inter', 'Newsreader', 'Lucide', 'ISC', 'A7s AI', 'en_US-ljspeech-medium']) {
    assert.ok(notices.includes(needle), needle)
  }
})

test('server entrypoint enforces rate limits on POST /api/session and POST /mcp and serves dynamic robots.txt and sitemap.xml', async () => {
  const { registerHooks } = await import('node:module')
  const { readFileSync } = await import('node:fs')
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (id === '@tanstack/react-start/server-entry') {
        return { url: 'data:text/javascript,export default { fetch: () => new Response("ok") }', shortCircuit: true }
      }
      if (id.startsWith('.') && !/\.\w+(\?raw)?$/.test(id)) {
        return next(id + (id === './features' ? '/index.ts' : '.ts'), context)
      }
      return next(id, context)
    },
    load(url, context, next) {
      if (url.endsWith('?raw')) {
        return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')) }
      }
      if (url.endsWith('/features/index.ts')) {
        return { format: 'module', shortCircuit: true, source: 'export const installed = () => true' }
      }
      if (new URL(url).pathname.endsWith('/src/server.ts')) {
        return {
          format: 'module-typescript',
          shortCircuit: true,
          source: readFileSync(new URL(url), 'utf8')
            .replaceAll('import.meta.env.DEV', 'false')
            .replace(/import\.meta\.glob\([^)]*\)/g, '{}'),
        }
      }
      return next(url, context)
    },
  })
  try {
    const { default: worker } = await import('../template/src/server.ts')
    const env = {
      ASSETS: { fetch: async () => new Response('asset') },
      DEMO_ACCESS_CODE: 'x'.repeat(32),
      SESSION_SECRET: 'y'.repeat(40),
      SITE_URL: 'https://product.example',
      RATE_LIMIT_SESSION_MAX: '2',
      RATE_LIMIT_SESSION_WINDOW: '60',
      RATE_LIMIT_MCP_MAX: '2',
      RATE_LIMIT_MCP_WINDOW: '60',
    }
    const postSession = () => worker.fetch(new Request('https://product.example/api/session', {
      method: 'POST',
      headers: { Origin: 'https://product.example', 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
      body: JSON.stringify({ code: 'wrong-code' }),
    }), env)
    assert.equal((await postSession()).status, 401)
    assert.equal((await postSession()).status, 401)
    const limitedSession = await postSession()
    assert.equal(limitedSession.status, 429)
    assert.ok(Number(limitedSession.headers.get('Retry-After')) >= 1)

    const postMcp = () => worker.fetch(new Request('https://product.example/mcp', {
      method: 'POST',
      headers: { Origin: 'https://product.example', 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.78' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    }), env)
    assert.equal((await postMcp()).status, 401)
    assert.equal((await postMcp()).status, 401)
    const limitedMcp = await postMcp()
    assert.equal(limitedMcp.status, 429)
    assert.ok(Number(limitedMcp.headers.get('Retry-After')) >= 1)

    const robotsPublic = await worker.fetch(new Request('https://product.example/robots.txt'), env)
    assert.equal(robotsPublic.status, 200)
    const robotsText = await robotsPublic.text()
    assert.match(robotsText, /Disallow: \/owner\/directory/)
    assert.match(robotsText, /Sitemap: https:\/\/product\.example\/sitemap\.xml/)

    const sitemapPublic = await worker.fetch(new Request('https://product.example/sitemap.xml'), env)
    assert.equal(sitemapPublic.status, 200)
    const xml = await sitemapPublic.text()
    assert.match(xml, /<loc>https:\/\/product\.example\/privacy<\/loc>/)
    assert.match(xml, /<loc>https:\/\/product\.example\/terms<\/loc>/)
    assert.match(xml, /<loc>https:\/\/product\.example\/refund<\/loc>/)

    const robotsDemo = await worker.fetch(new Request('https://demo.example/robots.txt'), { ...env, OFFICIAL_DEMO: 'true' })
    assert.equal(await robotsDemo.text(), 'User-agent: *\nDisallow: /\n')
    const sitemapDemo = await worker.fetch(new Request('https://demo.example/sitemap.xml'), { ...env, TEST_PROTECTION: 'true' })
    assert.equal(sitemapDemo.status, 404)
  } finally {
    hooks.deregister()
  }
})

test('P1-3: incremental --add marketing and --add commerce upgrade legacy cloudflare.config.ts with Turnstile bindings while preserving custom home and flagging unsafe overrides', async t => {
  const legacyCf = await readFile(join(root, 'scripts/fixtures/legacy-base-v1/cloudflare.config.ts'), 'utf8')
  const customHome = '// Custom homepage preserved during legacy Turnstile upgrade\nexport const kept = true\n'

  // Path A: legacy image project -> --add marketing -> --add commerce
  const dirA = await fixture(t)
  const appA = join(dirA, 'app')
  create(appA, '--modules', 'image')
  await writeFile(join(appA, 'cloudflare.config.ts'), legacyCf)
  await writeFile(join(appA, 'src/routes/index.tsx'), customHome)

  const planMkt = JSON.parse(create(appA, '--add', 'marketing', '--plan'))
  assert.ok(planMkt.upgrades.includes('cloudflare.config.ts'))
  create(appA, '--add', 'marketing')
  assert.equal(await readFile(join(appA, 'src/routes/index.tsx'), 'utf8'), customHome)
  const cfAfterMkt = await readFile(join(appA, 'cloudflare.config.ts'), 'utf8')
  for (const token of ['TURNSTILE_SITE_KEY', 'TURNSTILE_HOSTNAMES', 'TURNSTILE_SECRET_KEY', 'officialDemo']) {
    assert.ok(cfAfterMkt.includes(token), `expected ${token} after --add marketing`)
  }

  create(appA, '--add', 'commerce')
  assert.equal(await readFile(join(appA, 'src/routes/index.tsx'), 'utf8'), customHome)
  const cfAfterCom = await readFile(join(appA, 'cloudflare.config.ts'), 'utf8')
  for (const token of ['TURNSTILE_SITE_KEY', 'TURNSTILE_HOSTNAMES', 'TURNSTILE_SECRET_KEY', '...commerceBindings()']) {
    assert.ok(cfAfterCom.includes(token), `expected ${token} after --add commerce`)
  }

  // Path B: legacy image project directly -> --add commerce (with a custom env binding inside cloudflare.config.ts)
  const dirB = await fixture(t)
  const appB = join(dirB, 'app')
  create(appB, '--modules', 'image')
  const customEnvLegacyCf = legacyCf.replace('      ASSETS: bindings.assets(),', '      CUSTOM_FLAG: bindings.text(\'kept\'),\n      ASSETS: bindings.assets(),')
  await writeFile(join(appB, 'cloudflare.config.ts'), customEnvLegacyCf)
  await writeFile(join(appB, 'src/routes/index.tsx'), customHome)

  create(appB, '--add', 'commerce')
  const cfB = await readFile(join(appB, 'cloudflare.config.ts'), 'utf8')
  assert.ok(cfB.includes("CUSTOM_FLAG: bindings.text('kept')"), 'custom env binding must be preserved')
  assert.ok(cfB.includes('TURNSTILE_SITE_KEY') && cfB.includes('TURNSTILE_HOSTNAMES') && cfB.includes('TURNSTILE_SECRET_KEY'))
  assert.ok(cfB.includes('...commerceBindings()'))
  assert.equal(await readFile(join(appB, 'src/routes/index.tsx'), 'utf8'), customHome)

  // Path C: deeply customized non-standard cloudflare.config.ts reports explicit conflict in --plan (exit 1 + JSON conflicts)
  const dirC = await fixture(t)
  const appC = join(dirC, 'app')
  create(appC, '--modules', 'image')
  await writeFile(join(appC, 'cloudflare.config.ts'), 'export default { custom: true }\n')
  let conflictPlan = null
  try {
    create(appC, '--add', 'marketing', '--plan')
  } catch (error) {
    assert.equal(error.status, 1)
    conflictPlan = JSON.parse(error.stdout)
  }
  assert.ok(Array.isArray(conflictPlan?.conflicts) && conflictPlan.conflicts.some(c => c.path === 'cloudflare.config.ts'))

  // Path D (RC3 P1-3): valid legacy cloudflare.config.ts with alternative line breaks / single-line env formatting
  const { hasTurnstileInWorkerEnv } = await import('./base-upgrade.mjs')
  const formattedVariants = [
    // Brace on its own line + different indentation
    legacyCf.replace('    env: {\n', '    env:\n      {\n'),
    // Compact single-line env opening with inline spread
    legacyCf.replace('    env: {\n      ...media.env,', '    env: { ...media.env,'),
  ]
  for (const variant of formattedVariants) {
    const dirV = await fixture(t)
    const appV = join(dirV, 'app')
    create(appV, '--modules', 'image')
    await writeFile(join(appV, 'cloudflare.config.ts'), variant)
    await writeFile(join(appV, 'src/routes/index.tsx'), customHome)

    const plan1 = JSON.parse(create(appV, '--add', 'marketing', '--plan'))
    assert.ok(plan1.upgrades?.includes('cloudflare.config.ts'))
    create(appV, '--add', 'marketing')
    const upgradedCf = await readFile(join(appV, 'cloudflare.config.ts'), 'utf8')
    assert.equal(hasTurnstileInWorkerEnv(upgradedCf), true, 'upgraded cloudflare.config.ts must spread Turnstile inside worker.env')
    assert.equal(await readFile(join(appV, 'src/routes/index.tsx'), 'utf8'), customHome)

    // Second --plan must be a clean no-op
    const plan2 = JSON.parse(create(appV, '--add', 'marketing', '--plan'))
    assert.equal(plan2.wouldWrite, 0)
    assert.equal(plan2.conflicts, undefined)
  }

  // Path E (RC3 P1-3): declaring turnstileBindings at top-level without spreading it into worker.env must report conflict
  const dirE = await fixture(t)
  const appE = join(dirE, 'app')
  create(appE, '--modules', 'image')
  const brokenTopLevelOnly = legacyCf.replace(
    'export default defineConfig({',
    'const turnstileBindings = { TURNSTILE_SITE_KEY: bindings.text(""), TURNSTILE_HOSTNAMES: bindings.text(""), TURNSTILE_SECRET_KEY: bindings.secret() }\n\nexport default defineConfig({',
  )
  await writeFile(join(appE, 'cloudflare.config.ts'), brokenTopLevelOnly)
  let brokenConflict = null
  try {
    create(appE, '--add', 'marketing', '--plan')
  } catch (error) {
    assert.equal(error.status, 1)
    brokenConflict = JSON.parse(error.stdout)
  }
  assert.ok(brokenConflict?.conflicts?.some(c => c.path === 'cloudflare.config.ts'))
  assert.equal(await readFile(join(appE, 'cloudflare.config.ts'), 'utf8'), brokenTopLevelOnly)
})

test('P1-5: D1 databaseStatus and migrate reject unrelated tables, support --init-empty flow, and verify marked state', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { readdir } = await import('node:fs/promises')
  const { databaseStatus, migrate } = await import('../template/scripts/resources.mjs')

  const makeCf = sqlite => args => {
    if (args[0] === 'd1' && args[1] === 'raw') {
      const sqlIdx = args.indexOf('--sql')
      const sqlText = args[sqlIdx + 1]
      const params = []
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '--params') params.push(args[i + 1])
      }
      const stmt = sqlite.prepare(sqlText)
      const rows = params.length ? stmt.all(...params) : stmt.all()
      return [{ success: true, results: { columns: rows[0] ? Object.keys(rows[0]) : [], rows: rows.map(r => Object.values(r)) } }]
    }
    if (args[0] === 'd1' && args[1] === 'migrations' && args[2] === 'apply') {
      const dir = args[args.indexOf('--dir') + 1]
      const table = args[args.indexOf('--table') + 1]
      sqlite.exec(`CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)`)
      const applied = new Set(sqlite.prepare(`SELECT name FROM ${table}`).all().map(r => r.name))
      const files = execFileSync('ls', [dir], { encoding: 'utf8' }).trim().split('\n').filter(f => f.endsWith('.sql')).sort()
      const ran = []
      for (const file of files) {
        if (applied.has(file)) continue
        const sqlBody = execFileSync('cat', [join(dir, file)], { encoding: 'utf8' })
        sqlite.exec(sqlBody)
        sqlite.prepare(`INSERT INTO ${table} (name) VALUES (?)`).run(file)
        ran.push({ name: file })
      }
      return { migrations: ran }
    }
    throw new Error(`unexpected cf call: ${args.join(' ')}`)
  }

  const plan = {
    db: 'test-db',
    origin: 'https://product.example',
    mode: 'owner',
    owner: true,
    resource: false,
  }

  const prevCwd = process.cwd()
  process.chdir(join(root, 'template'))
  try {
    // 1. Populated unrelated database (e.g. pre-seeded waitlist/rate-limit table before owner init) is rejected on both paths
    const polluted = new DatabaseSync(':memory:')
    polluted.exec('CREATE TABLE starter_waitlist (id TEXT PRIMARY KEY)')
    await assert.rejects(
      () => databaseStatus(makeCf(polluted), plan, { apply: true, local: true }),
      /D1 is unmarked/,
    )
    await assert.rejects(
      () => databaseStatus(makeCf(polluted), plan, { initialize: true, local: true }),
      /Refusing to initialize a populated or unrelated database/,
    )

    // 2. Path B (--init-empty --apply-migrations): fresh empty DB -> unmarked on regular check -> initialize+migrate -> regular check passes
    const clean = new DatabaseSync(':memory:')
    await assert.rejects(
      () => databaseStatus(makeCf(clean), plan, { local: true }),
      /D1 is unmarked/,
    )
    await migrate(makeCf(clean), plan, { apply: true, initialize: true, local: true })
    const after = await databaseStatus(makeCf(clean), plan, { local: true })
    assert.equal(after.marked, true)
    assert.deepEqual(after.pending, [])
    assert.equal(after.schemaCompatible, true)
    assert.ok((await readdir('media/owner-migrations')).length >= 1)
  } finally {
    process.chdir(prevCwd)
  }
})

test('P1-5 Path B media preflight: existing private R2 bucket with missing Queue requires both --reuse-media and --create-missing', async () => {
  const { mediaStatus } = await import('../template/scripts/resources.mjs')
  const mediaConfigSrc = await readFile(join(root, 'template/media/config.ts'), 'utf8')
  assert.match(mediaConfigSrc, /const resource = name\.length <= 57\s*\?\s*name \+ '-media'/)
  const resource = 'my-product-media'

  // Simulate new project with no local receipt, existing private bucket `my-product-media`, and missing Queue
  const cf = args => {
    const key = args.slice(0, 4).join(' ')
    if (key === 'r2 buckets list --name-contains') {
      return { buckets: [{ name: resource, creation_date: '2026-12-14T00:00:00Z' }] }
    }
    if (args[0] === 'r2' && args[1] === 'buckets' && args[2] === 'domains' && args[3] === 'managed') {
      return { enabled: false }
    }
    if (args[0] === 'r2' && args[1] === 'buckets' && args[2] === 'domains' && args[3] === 'custom') {
      return { domains: [] }
    }
    if (args[0] === 'queues' && args[1] === 'list') {
      return { queues: [] }
    }
    throw new Error(`unexpected cf call: ${args.join(' ')}`)
  }

  const plan = { name: 'my-product', resource, renderer: false }
  const resources = mediaStatus(cf, plan)
  assert.equal(resources.bucket?.name, 'my-product-media')
  assert.equal(resources.queue, undefined)

  // Mirror deploy.mjs media preflight gate (lines 124-133) directly against returned resources
  const evaluateDeployMediaPreflight = ({ reuseMedia = false, createMissing = false, receipt = {} } = {}) => {
    const bindingIDs = { bucket: resources.bucket?.creation_date, queue: resources.queue?.queue_id, app: resources.app?.id }
    for (const [key, id] of Object.entries(bindingIDs)) {
      if (receipt[key] && receipt[key] !== id) throw new Error('Saved media resource changed or disappeared. Review ' + key + ' before retrying.')
      if (id && !receipt[key] && !reuseMedia) throw new Error('Confirm ownership of the existing ' + key + ' before --reuse-media.')
    }
    if ((!resources.bucket || !resources.queue || (plan.renderer && !resources.app)) && !createMissing) {
      throw new Error('Media resources missing. Authorize --create-missing after reviewing the resource names.')
    }
    return true
  }

  assert.throws(
    () => evaluateDeployMediaPreflight({ reuseMedia: false, createMissing: false }),
    /Confirm ownership of the existing bucket before --reuse-media\./,
  )
  assert.throws(
    () => evaluateDeployMediaPreflight({ reuseMedia: true, createMissing: false }),
    /Media resources missing\. Authorize --create-missing after reviewing the resource names\./,
  )
  assert.equal(evaluateDeployMediaPreflight({ reuseMedia: true, createMissing: true }), true)
})

test('P2-07: START.md cmo.json example passes real readEvent, runCmo, and draft validation with zero parameter errors', async () => {
  const { readEvent, runCmo } = await import('./growth/cmo.mjs')
  const { draft } = await import('./growth/draft.mjs')

  const doc = await readFile(join(root, 'START.md'), 'utf8')
  const anchor = doc.indexOf('Keep your private `cmo.json`')
  assert.ok(anchor > 0, 'START.md must contain cmo.json example')
  const match = doc.slice(anchor).match(/[ \t]*```json\n([\s\S]*?)\n[ \t]*```/)
  assert.ok(match, 'START.md must contain a JSON block for cmo.json')
  const cfg = JSON.parse(match[1])

  const mockFetcher = async url => {
    const u = new URL(url)
    if (u.pathname === '/api/sites') {
      return Response.json({ data: [{ id: cfg.siteId, domain: cfg.domain, timezone: 'UTC' }] })
    }
    if (u.pathname.endsWith('/stats/timeseries')) {
      return Response.json({
        meta: { siteId: cfg.siteId, timezone: 'UTC', range: { from: cfg.from, to: cfg.to }, source: 'events', dailyOnly: false },
        data: [{ human: 120, ai: 3 }],
      })
    }
    if (u.pathname.endsWith('/stats/ai-readers')) {
      return Response.json({
        meta: { siteId: cfg.siteId, timezone: 'UTC', range: { from: cfg.from, to: cfg.to }, source: 'events', dailyOnly: false },
        data: [{ class: 'bot', visits: 5 }],
      })
    }
    throw new Error(`unexpected mock fetch: ${u.href}`)
  }

  const readRes = await readEvent(cfg, 'a7s_stats_fixture_key', mockFetcher)
  assert.equal(readRes.status, 'read')
  assert.equal(readRes.eventMeaning, 'real_completion')

  const cmoRes = await runCmo(cfg, 'a7s_stats_fixture_key', mockFetcher, new Date('2026-12-14T12:00:00Z'))
  assert.equal(cmoRes.status, 'goal_met')
  assert.equal(cmoRes.eventMeaning, 'real_completion')

  // Without draft authorization -> skipped_without_draft_authorization
  const { draft: _omit, ...noDraftCfg } = cfg
  assert.deepEqual(draft('/tmp/unused', noDraftCfg, () => { throw new Error('must not run') }), {
    status: 'skipped_without_draft_authorization',
  })

  // With full START.md config + mock git/gh runner -> passes checkBranches, environment, reviewedRevision, and returns draft status
  const baseSha = 'fedcba9876543210fedcba9876543210fedcba98'
  const mockRunner = (_cwd, file, args) => {
    if (file === 'git' && args[0] === 'remote') return `https://github.com/${cfg.repo}`
    if (file === 'gh' && args[0] === 'repo') {
      return JSON.stringify({ nameWithOwner: cfg.repo, isPrivate: true, viewerPermission: 'ADMIN' })
    }
    if (file === 'git' && args[0] === 'branch') return cfg.head
    if (file === 'git' && args[0] === 'status') return ''
    if (file === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return baseSha
    if (file === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD') return cfg.reviewedRevision
    if (file === 'git' && args[0] === 'merge-base') return baseSha
    if (file === 'git' && args[0] === 'diff') return 'src/routes/index.tsx'
    if (file === 'pnpm') return 'ok'
    if (file === 'git' && args[0] === 'ls-remote') return `${baseSha}\trefs/heads/${cfg.base}`
    if (file === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return JSON.stringify([{
        url: `https://github.com/${cfg.repo}/pull/1`,
        isDraft: true,
        isCrossRepository: false,
        state: 'OPEN',
        headRefOid: cfg.reviewedRevision,
      }])
    }
    throw new Error(`unexpected runner call: ${file} ${args.join(' ')}`)
  }
  const draftRes = draft('/tmp/unused', cfg, mockRunner)
  assert.equal(draftRes.url, `https://github.com/${cfg.repo}/pull/1`)
})

test('P2-05: read-only MCP liveMcpResponse rejects write tools with JSON-RPC -32602 Unknown tool', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { liveMcpResponse } from './src/media/rpc.ts'
    const readOnlyLive = {
      name: 'test-mcp',
      tools: [{ name: 'get_media_task', description: 'read', inputSchema: { type: 'object' } }],
      async call() { return { value: { ok: true } } },
    }
    for (const writeTool of ['submit_media', 'cancel_media_task']) {
      const res = await liveMcpResponse(
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: writeTool, arguments: {} } },
        '2025-11-25',
        readOnlyLive,
      )
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.error.code, -32602)
      assert.equal(body.error.message, 'Unknown tool')
    }
  `
  execFileSync(
    process.execPath,
    ['--import', './tests/media/ts-resolution.mjs', '--input-type=module', '-e', script],
    { cwd: join(root, 'template'), stdio: 'pipe' },
  )
})

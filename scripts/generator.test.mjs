import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { configure } from './growth/site.mjs'
import { previewPort, startPreview } from '../modules/marketing/tests/marketing/preview.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = fileURLToPath(new URL('../.scratch/', import.meta.url))
const legacyV103MediaFixture = fileURLToPath(new URL('./fixtures/legacy-v103-media/', import.meta.url))
const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir'

function isWindowsSymlinkPrivilegeError(error) {
  return process.platform === 'win32' && (error?.code === 'EPERM' || error?.code === 'EACCES')
}

function runPnpm(args, options) {
  const execPath = process.env.npm_execpath
  if (execPath && /pnpm/i.test(execPath)) {
    if (/\.[cm]?js$/i.test(execPath)) return execFileSync(process.execPath, [execPath, ...args], options)
    return execFileSync(execPath, args, options)
  }
  if (process.platform === 'win32') {
    return execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'pnpm', ...args], options)
  }
  return execFileSync('pnpm', args, options)
}

async function fixture(t) {
  await mkdir(scratch, { recursive: true })
  const dir = await mkdtemp(join(scratch, 'generator-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function create(target, ...args) {
  return execFileSync(process.execPath, [fileURLToPath(new URL('create.mjs', import.meta.url)), '--target', target, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

test('creates from an empty directory, keeps edits, and adds only requested assets', async t => {
  const target = await fixture(t)
  create(target, '--name', 'my-image-test', '--modules', 'image')
  assert.deepEqual((await readdir(join(target, 'public/sample'))).sort(), ['MEDIA-LICENSE.txt', 'poster.jpg'])
  const page = join(target, 'src/routes/index.tsx')
  await writeFile(page, 'site-specific code')
  const newChecks = ['appearance.spec.ts', 'handoff.spec.ts', 'entry-links.spec.ts']
  for (const file of newChecks) await rm(join(target, 'tests', file))
  const config = join(target, 'cloudflare.config.ts')
  await writeFile(config, 'site-specific config')
  create(target, '--add', 'tts')
  assert.equal(await readFile(page, 'utf8'), 'site-specific code')
  const keptTests = await readdir(join(target, 'tests'))
  assert.ok(newChecks.every(file => !keptTests.includes(file)))
  assert.equal(await readFile(config, 'utf8'), 'site-specific config')
  assert.equal(JSON.parse(create(target, '--add', 'tts')).written, 0)
  assert.deepEqual((await readdir(join(target, 'public/sample'))).sort(), [
    'MEDIA-LICENSE.txt', 'captions.vtt', 'poster.jpg', 'voiceover.mp3',
  ])
})

test('--add marketing typechecks with the two-argument public helpers retained from v1.1.0', async t => {
  const cwd = await fixture(t)
  create(cwd, '--name', 'legacy-locale-site')
  const head = join(cwd, 'src/public-head.ts')
  const paths = join(cwd, 'src/locale-paths.ts')
  // Pin the published signatures without fetching a tag or copying a whole starter.
  const legacyHead = `import type { Locale } from './i18n'
import { buildHeadMeta, type PageMetaInput } from './seo'
export function publicHead(
  input: PageMetaInput & { canonicalPath: string },
  copy?: (locale: Locale) => { title: string; description: string },
) {
  return buildHeadMeta({ ...input, ...copy?.('en') })
}
`
  const legacyPaths = `import type { Locale } from './i18n'
import { publicHref as href } from './site-paths'
export * from './site-paths'
export const publicHref: (path: string, locale: Locale) => string = href
`
  await cp(paths, join(cwd, 'src/site-paths.ts'))
  await writeFile(paths, legacyPaths)
  await writeFile(head, legacyHead)
  await rm(join(cwd, 'src/route-head.ts'))

  create(cwd, '--add', 'marketing')
  assert.equal(await readFile(head, 'utf8'), legacyHead)
  assert.equal(await readFile(paths, 'utf8'), legacyPaths)
  assert.equal(JSON.parse(create(cwd, '--add', 'marketing', '--plan')).wouldWrite, 0)
  runPnpm(['install', '--frozen-lockfile'], { cwd, stdio: 'pipe' })
  runPnpm(['run', 'typecheck'], { cwd, stdio: 'pipe' })
})

test('only --add marketing upgrades stock v1.1.0 locale routing and preserves customized files', async t => {
  const revision = '19f627ddc92e16dcdae5931015ba14c972ee005d'
  const git = ['-C', root]
  if (spawnSync('git', [...git, 'cat-file', '-e', revision], { stdio: 'ignore' }).status !== 0) {
    return t.skip('requires the v1.1.0 commit in local history')
  }
  const files = ['src/router.tsx', 'src/locale-paths.ts']
  for (const customized of [false, true]) {
    const cwd = await fixture(t)
    create(cwd, '--name', 'existing-router')
    const original = new Map()
    for (const file of files) {
      const stock = execFileSync('git', [...git, 'show', revision + ':template/' + file], { encoding: 'utf8' })
      original.set(file, stock + (customized ? '\n// site-specific routing\n' : ''))
      await writeFile(join(cwd, file), original.get(file))
    }
    const other = JSON.parse(create(cwd, '--add', 'image', '--plan'))
    const plan = JSON.parse(create(cwd, '--add', 'marketing', '--plan'))
    for (const file of files) {
      assert.ok(!other.upgrades?.includes(file))
      assert.equal(plan.upgrades?.includes(file) ?? false, !customized)
      assert.equal(await readFile(join(cwd, file), 'utf8'), original.get(file))
    }
    create(cwd, '--add', 'marketing')
    for (const file of files) {
      const expected = customized ? original.get(file) : await readFile(join(root, 'template', file), 'utf8')
      assert.equal(await readFile(join(cwd, file), 'utf8'), expected)
    }
    assert.equal(JSON.parse(create(cwd, '--add', 'marketing', '--plan')).wouldWrite, 0)
  }
})

test('selects a preset from a short brief without copying it into the project', async t => {
  const root = await fixture(t)
  const target = join(root, 'project')
  const brief = join(root, 'draft.md')
  await writeFile(brief, '做一个发布助手。')
  const plan = JSON.parse(create(target, '--brief', brief, '--plan'))
  assert.ok(plan.modules.includes('launch-assistant'))
  assert.deepEqual(await readdir(root), ['draft.md'])
  create(target, '--brief', brief)
  assert.equal((await readFile(join(target, 'public/sample/launch-kit.zip'))).subarray(0, 4).toString('hex'), '504b0304')
  assert.ok(!(await readdir(target)).includes('draft.md'))
})

test('spoken briefs include voice without enabling services or confusing captions and downloads with speech', async t => {
  const root = await fixture(t)
  const target = join(root, 'project')
  const brief = join(root, 'wish.md')
  const english = 'Create a poster and a narrated, captioned 15-second video from one product description'
  const chinese = '输入一句产品介绍，生成一张海报和一条带配音字幕的 15 秒短片'
  for (const [description, expected] of [
    [english, ['image', 'video', 'tts']],
    [chinese, ['image', 'video', 'tts']],
    ['Create a film with a voice-over.', ['video', 'tts']],
    ['生成一段有旁白的视频。', ['video', 'tts']],
    ['Create a poster and a captioned video.', ['image', 'video']],
    ['Make a caption-only video without narration.', ['video']],
    ['生成字幕视频，不需要配音。', ['video']],
    ['生成一张海报和字幕短片。', ['image', 'video']],
    ['Download the narrated video.', ['video']],
    ['只下载已有的配音视频。', ['video']],
    ['Only download the existing files.', []],
    ['下载素材包。', []],
  ]) {
    await writeFile(brief, description)
    assert.deepEqual(JSON.parse(create(target, '--brief', brief, '--plan')).modules, expected, description)
  }
  await writeFile(brief, english)
  assert.deepEqual(JSON.parse(create(target, '--brief', brief, '--modules', 'image', '--plan')).modules, ['image'])
  create(target, '--brief', brief)
  assert.deepEqual((await readdir(join(target, 'src/features/installed'))).sort(), ['image.ts', 'tts.ts', 'video.ts'])
  assert.ok((await readFile(join(target, 'public/sample/voiceover.mp3'))).length > 0)
  assert.equal(JSON.parse(create(target, '--brief', brief)).written, 0)
})

test('scopes media exclusions to a list and keeps separate requests for narration', async t => {
  const root = await fixture(t)
  const target = join(root, 'project')
  const brief = join(root, 'wish.md')
  const entries = [
    ['Make a video without voiceover or tts.', ['video']],
    ['做个视频，不要语音和配音。', ['video']],
    ['Create a poster and video without voice-over, captions or TTS.', ['image', 'video']],
    ['做海报，不要视频、语音和配音。', ['image']],
    ['Narrate the video.', ['video', 'tts']],
    ["Don't narrate the video.", ['video']],
    ['不要图像但要旁白。', ['tts']],
    ['No images or videos, but add a voice-over.', ['tts']],
    ['No narration or TTS for the poster, but narrate the video.', ['image', 'video', 'tts']],
    ['不要语音和配音，但给新短片加旁白。', ['video', 'tts']],
    ['Create a poster. Just download voiceover samples.', ['image']],
    ['只下载旧配音。', []],
    ['只下载旧视频的配音。', ['video']],
    ['Download an existing video with narration.', ['video']],
    ['Download the old voiceover, but narrate a new video.', ['video', 'tts']],
    ['只下载旧配音，然后给新视频加旁白。', ['video', 'tts']],
    ['Create a video without voiceover or TTS. Add an agent API.', ['video', 'agent-api']],
  ]
  for (const [wish, modules] of entries) {
    await writeFile(brief, wish)
    assert.deepEqual(JSON.parse(create(target, '--brief', brief, '--plan')).modules, modules, wish)
  }
  assert.deepEqual(await readdir(root), ['wish.md'])
})

const downloadBrief = '做一个产品发布助手。我填一句产品介绍，想拿到海报、15 秒配音短片和独立素材包。预览后，帮我看看有多少人真正下载了成品。'

test('plans optional download measurement from common Chinese and English requests', async t => {
  const root = await fixture(t)
  const target = join(root, 'project')
  const brief = join(root, 'wish.md')
  const entries = [
    [downloadBrief, ['launch-assistant', 'a7s']],
    ['做一个发布助手。预览后告诉我下载了几次。', ['launch-assistant', 'a7s']],
    ['做一个发布助手。我想看导出转化率。', ['launch-assistant', 'a7s']],
    ['Build a launch assistant. How many people actually downloaded it?', ['launch-assistant', 'a7s']],
    ['Build a launch assistant. How many times was the kit downloaded?', ['launch-assistant', 'a7s']],
    ['Build an image tool and show the export conversion rate.', ['image', 'a7s']],
    ['做一个海报工具，上线后分析用户行为。', ['image', 'a7s']],
    ['Build an image tool with user behavior analytics.', ['image', 'a7s']],
    ['做一个发布助手，提供海报和素材包下载。', ['launch-assistant']],
    ['做一个发布助手，看看多少人可以下载。', ['launch-assistant']],
    ['做一个发布助手，生成一张统计图供下载。', ['launch-assistant']],
    ['Build a launch assistant that lets people download the ZIP.', ['launch-assistant']],
    [downloadBrief + '不要统计，也不接入 a7S。', ['launch-assistant']],
    [downloadBrief + '先保留现有选择。', ['launch-assistant']],
    ['Build a launch assistant. How many people actually downloaded it? Keep our existing analytics.', ['launch-assistant']],
    ['Build a launch assistant. How many people actually downloaded it? Do not track downloads.', ['launch-assistant']],
    ['Build a launch assistant. How many downloads? No analytics for now.', ['launch-assistant']],
  ]
  for (const [wish, modules] of entries) {
    await writeFile(brief, wish)
    assert.deepEqual(JSON.parse(create(target, '--brief', brief, '--plan')).modules, modules, wish)
  }
  await writeFile(brief, downloadBrief)
  const modules = ['launch-assistant', 'image', 'video', 'tts', 'agent-api', 'a7s']
  assert.deepEqual(JSON.parse(create(target, '--brief', brief, '--modules', modules.join(','), '--plan')).modules, modules)
  assert.deepEqual(JSON.parse(create(target, '--brief', brief, '--modules', 'launch-assistant', '--plan')).modules, ['launch-assistant'])
  assert.deepEqual(await readdir(root), ['wish.md'])
})

test('adds inferred analytics once and keeps custom files and the collection decision', async t => {
  const root = await fixture(t)
  const target = join(root, 'project')
  const brief = join(root, 'wish.md')
  create(target, '--modules', 'launch-assistant')
  const page = join(target, 'src/routes/index.tsx')
  const siteConfig = join(target, 'site.config.json')
  await writeFile(page, 'site-specific landing page')
  const original = JSON.parse(await readFile(siteConfig, 'utf8'))
  assert.equal(original.analytics.enabled, false)
  const customized = JSON.stringify({ ...original, publicAgentGuide: true, note: 'keep local settings' }, null, 2)
  await writeFile(siteConfig, customized)
  await writeFile(brief, downloadBrief)
  assert.equal(JSON.parse(create(target, '--brief', brief)).written, 1)
  assert.equal(JSON.parse(create(target, '--brief', brief)).written, 0)
  assert.equal((await configure(target, { decision: 'skip' })).status, 'skipped')
  await writeFile(brief, downloadBrief + '不要统计。')
  assert.equal(JSON.parse(create(target, '--brief', brief)).written, 0)
  assert.equal(await readFile(page, 'utf8'), 'site-specific landing page')
  assert.equal(await readFile(siteConfig, 'utf8'), customized)
  assert.equal(await readFile(join(target, 'src/features/installed/a7s.ts'), 'utf8'), 'export {}\n')
})

test('allocates distinct Worker names and reuses each initial name', async t => {
  const root = await fixture(t)
  const first = join(root, 'one', 'My Launch')
  const second = join(root, 'two', 'My Launch')
  const one = JSON.parse(create(first))
  const two = JSON.parse(create(second))
  assert.match(one.project, /^my-launch-[a-f0-9]{12}$/)
  assert.match(two.project, /^my-launch-[a-f0-9]{12}$/)
  assert.notEqual(one.project, two.project)
  assert.equal(JSON.parse(create(first)).project, one.project)
  assert.equal(JSON.parse(await readFile(join(first, 'starter.json'), 'utf8')).name, one.project)
})

test('keeps the supplied Markdown when it is the only input in a new directory', async t => {
  const target = await fixture(t)
  const brief = join(target, 'brief.md')
  const wish = '# My launch assistant\nWrite a product brief here.\n'
  await writeFile(brief, wish)
  assert.ok(JSON.parse(create(target, '--brief', brief, '--plan')).modules.includes('launch-assistant'))
  assert.deepEqual(await readdir(target), ['brief.md'])
  create(target, '--brief', brief)
  assert.equal(await readFile(brief, 'utf8'), wish)
  assert.equal(JSON.parse(create(target, '--brief', brief)).written, 0)
})

test('detects an existing framework and describes an additive plan', async t => {
  const target = await fixture(t)
  await writeFile(join(target, 'package.json'), JSON.stringify({ dependencies: { next: '1.0.0' } }))
  const plan = JSON.parse(create(target, '--modules', 'a7s', '--plan'))
  assert.equal(plan.project, 'Next.js')
  assert.throws(() => create(target, '--modules', 'a7s'), /Existing project detected/)
  assert.deepEqual(await readdir(target), ['package.json'])
})

test('refuses to write through a symbolic link in a generated project', async t => {
  const root = await fixture(t)
  const target = join(root, 'project')
  const outside = join(root, 'outside')
  await mkdir(outside)
  create(target, '--modules', 'image')
  await symlink(outside, join(target, 'public/sample/captions.vtt'), directoryLinkType)
  assert.throws(() => create(target, '--add', 'tts'), /Refusing symbolic link/)
  assert.deepEqual(await readdir(outside), [])
})

test('adds commerce to a customized image product and safely resumes partial installation', async t => {
  const target = await fixture(t)
  create(target, '--modules', 'image')
  const custom = join(target, 'src/routes/index.tsx')
  const config = join(target, 'cloudflare.config.ts')
  const unrelatedData = join(target, 'avatar-history.sqlite')
  const data = Buffer.from([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65])
  await writeFile(unrelatedData, data)
  await writeFile(custom, 'site-owned avatar page')
  await writeFile(config, '// site-owned configuration\n' + await readFile(config, 'utf8'))
  const manifest = join(target, 'package.json')
  const lockPath = join(target, 'pnpm-lock.yaml')
  const before = JSON.parse(await readFile(manifest, 'utf8'))
  assert.equal(before.dependencies['@waffo/pancake-ts'], undefined)
  before.dependencies.ansis = '4.5.0'
  before.scripts['site:check'] = 'node src/custom-avatar.ts'
  await writeFile(manifest, JSON.stringify(before, null, 2) + '\n')
  const customLockEntry = '      ansis:\n        specifier: 4.5.0\n        version: 4.5.0\n'
  const beforeLock = (await readFile(lockPath, 'utf8')).replace('    dependencies:\n', '    dependencies:\n' + customLockEntry)
  await writeFile(lockPath, beforeLock)
  assert.ok(!(await readdir(target)).includes('commerce'))
  const plan = JSON.parse(create(target, '--add', 'credit-packs', '--plan'))
  assert.ok(plan.wouldWrite > 4)
  assert.ok(!(await readdir(target)).includes('commerce'))
  create(target, '--add', 'credit-packs')
  assert.equal(await readFile(custom, 'utf8'), 'site-owned avatar page')
  assert.deepEqual(await readFile(unrelatedData), data)
  assert.match(await readFile(config, 'utf8'), /site-owned configuration/)
  assert.match(await readFile(config, 'utf8'), /\.\.\.commerceBindings\(\)/)
  const after = JSON.parse(await readFile(manifest, 'utf8'))
  assert.equal(after.dependencies.ansis, '4.5.0')
  assert.equal(after.scripts['site:check'], before.scripts['site:check'])
  assert.equal(after.scripts['test:commerce'], 'node --test "commerce/tests/*.test.ts"')
  const addedLock = await readFile(lockPath, 'utf8')
  assert.ok(addedLock.includes(customLockEntry))
  assert.match(addedLock, /'@waffo\/pancake-ts':\n        specifier: 0\.30\.0\n        version: 0\.30\.0/)
  assert.match(addedLock, /'@waffo\/pancake-ts@0\.30\.0': \{\}/)
  const migration = join(target, 'commerce/migrations/0002_billing.sql')
  const migrationText = await readFile(migration, 'utf8')
  await rm(migration)
  assert.equal(JSON.parse(create(target, '--add', 'credit-packs')).written, 1)
  assert.equal(await readFile(migration, 'utf8'), migrationText)
  assert.equal(JSON.parse(create(target, '--add', 'credit-packs')).written, 0)
  assert.equal(await readFile(lockPath, 'utf8'), addedLock)
})

test('adds optional media without replacing an existing site customization', async t => {
  const target = await fixture(t)
  create(target, '--modules', 'image')
  const configPath = join(target, 'cloudflare.config.ts')
  const page = join(target, 'src/routes/index.tsx')
  const base = await readFile(configPath, 'utf8')
  await writeFile(configPath, base + '\n// Custom deployment notes\n')
  await writeFile(page, 'custom image workspace')
  create(target, '--add', 'media')
  const mediaConfig = await readFile(configPath, 'utf8')
  assert.match(mediaConfig, /entrypoint: '\.\/src\/media\/entry\.ts'/)
  assert.match(mediaConfig, /Custom deployment notes/)
  assert.doesNotMatch(mediaConfig, /commerceBindings/)
  assert.equal(await readFile(page, 'utf8'), 'custom image workspace')
  assert.ok(!(await readdir(join(target, 'media'))).includes('Dockerfile'))
  create(target, '--add', 'launch-assistant')
  assert.ok((await readdir(join(target, 'media'))).includes('Dockerfile'))
  assert.equal(JSON.parse(create(target, '--add', 'media,launch-assistant')).written, 0)
})

test('composes media and Commerce in either installation order', async t => {
  const commerceFiles = new URL('../modules/commerce/', import.meta.url)
  try { await readdir(commerceFiles) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    t.skip('Commerce is verified when both module sources are present')
    return
  }
  const results = []
  for (const order of [['media', 'commerce'], ['commerce', 'media'], ['media,commerce']]) {
    const target = await fixture(t)
    create(target, '--name', 'combined-workspace', '--modules', 'launch-assistant,agent-api')
    const config = join(target, 'cloudflare.config.ts')
    const page = join(target, 'src/routes/index.tsx')
    await writeFile(config, (await readFile(config, 'utf8')).replace('workersDev: true', 'workersDev: false') + '\n// Custom note\n')
    await writeFile(page, 'custom landing page')
    for (const feature of order) {
      create(target, '--add', feature)
      if (feature === 'commerce' && order[0] === 'commerce') {
        const partial = await readFile(config, 'utf8')
        assert.match(partial, /entrypoint: '\.\/src\/commerce\/entry\.ts'/)
      }
    }
    const source = await readFile(join(target, 'src/starter-combined.ts'), 'utf8')
    const final = await readFile(config, 'utf8')
    assert.match(source, /export \{ MediaRenderer \} from '\.\/media\/entry'/)
    assert.match(source, /export default withCommerce\(mediaWorker\)/)
    assert.match(final, /entrypoint: '\.\/src\/starter-combined\.ts'/)
    assert.match(final, /\.\.\.commerceBindings\(\)/)
    assert.match(final, /\.\.\.media\.env/)
    assert.match(final, /workersDev: false/)
    assert.match(final, /Custom note/)
    assert.equal(await readFile(page, 'utf8'), 'custom landing page')
    assert.equal(JSON.parse(create(target, '--add', 'media,commerce')).written, 0)
    results.push(final)
  }
  assert.equal(new Set(results).size, 1)
})

test('installs live media into the earlier Starter configuration and keeps its homepage', async t => {
  const target = await fixture(t)
  create(target, '--modules', 'image')
  const configPath = join(target, 'cloudflare.config.ts')
  const entryPath = join(target, 'src/routes/index.tsx')
  const typesPath = join(target, 'tsconfig.json')
  await writeFile(configPath, `import { defineConfig, bindings } from 'cf/config'
export default defineConfig({
  worker: {
    entrypoint: './src/server.ts',
    workersDev: false,
    env: {
      DEMO_MODE: bindings.text('true'),
    },
  },
})
`)
  await writeFile(entryPath, 'User-owned homepage')
  await writeFile(typesPath, (await readFile(typesPath, 'utf8')).replace('    "allowImportingTsExtensions": true,\n', ''))
  create(target, '--add', 'media')
  const config = await readFile(configPath, 'utf8')
  assert.match(config, /mediaCloudflare\(/)
  assert.match(config, /exports: media.exports/)
  assert.match(config, /entrypoint: '\.\/src\/media\/entry\.ts'/)
  assert.match(config, /workersDev: false/)
  assert.equal(await readFile(entryPath, 'utf8'), 'User-owned homepage')
  assert.match(await readFile(typesPath, 'utf8'), /"allowImportingTsExtensions": true/)
  assert.match(await readFile(join(target, 'src/routes/media.tsx'), 'utf8'), /createFileRoute\('\/media'\)/)
  assert.match(await readFile(join(target, 'src/media/ai/openrouter-text.ts'), 'utf8'), /class OpenRouterTextProvider/)
  assert.match(await readFile(join(target, 'media/text-provider.ts'), 'utf8'), /resolveTextProviderConfig/)
  assert.equal(JSON.parse(create(target, '--add', 'media')).written, 0)
})

test('incremental --add on an existing project is idempotent and preserves customized homepage and site.config.json', async t => {
  const target = await fixture(t)
  create(target, '--modules', 'agent-api,media')
  const homePath = join(target, 'src/routes/index.tsx')
  const sitePath = join(target, 'site.config.json')
  const customHome = 'export const Route = "custom-home"\n'
  const customSite = JSON.stringify({
    ...JSON.parse(await readFile(sitePath, 'utf8')),
    media: { textProvider: 'openrouter', openrouterModel: 'openai/gpt-4.1-mini' },
  }, null, 2) + '\n'
  await writeFile(homePath, customHome)
  await writeFile(sitePath, customSite)
  const firstAdd = JSON.parse(create(target, '--add', 'marketing'))
  assert.ok(firstAdd.written > 0)
  assert.equal(await readFile(homePath, 'utf8'), customHome)
  assert.equal(await readFile(sitePath, 'utf8'), customSite)
  const secondAdd = JSON.parse(create(target, '--add', 'marketing,media'))
  assert.equal(secondAdd.written, 0)
  assert.equal(await readFile(homePath, 'utf8'), customHome)
  assert.equal(await readFile(sitePath, 'utf8'), customSite)
})

test('built marketing SSR follows linked posts, ignores unpublished files and checks escaped custom canonicals', async t => {
  const target = await fixture(t)
  create(target, '--modules', 'marketing')
  const sitePath = join(target, 'site.config.json')
  const site = JSON.parse(await readFile(sitePath, 'utf8'))
  site.seo.siteUrl = 'https://blog.example'
  await writeFile(sitePath, JSON.stringify(site))
  const blog = join(target, 'src/marketing/content/blog')
  await rm(blog, { recursive: true })
  await mkdir(join(blog, 'folder.md'), { recursive: true })
  await writeFile(join(blog, 'UPPER.MD'), '---\nslug: ghost-upper\nlang: fr\n---\nIgnored')
  await writeFile(join(blog, '.hidden.md'), '---\nslug: ghost-hidden\nlang: de\n---\nIgnored')
  await writeFile(join(blog, 'post.md'), '---\nslug: news&notes\ntitle: PostTitleMarker\n---\nPostBodyMarker')
  await writeFile(join(blog, '../changelog.md'), '## ReleaseBodyMarker')
  await mkdir(join(blog, 'sub'))
  const linkedSource = '---\nslug: not-a-real-post-slug\nlang: zh\n---\nLinkedBodyMarker'
  await writeFile(join(blog, 'sub/source.md'), linkedSource)
  try {
    await symlink('sub/source.md', join(blog, 'linked.md'))
  } catch (error) {
    if (!isWindowsSymlinkPrivilegeError(error)) throw error
    t.diagnostic('Skipped file symlink blog post on Windows without symlink privileges; using a regular file fallback')
    await writeFile(join(blog, 'linked.md'), linkedSource)
  }

  const env = { ...process.env, STARTER_REQUIRE_MARKETING_SSR: 'true' }
  delete env.NODE_TEST_CONTEXT
  const options = { cwd: target, env, stdio: 'pipe' }
  runPnpm(['install', '--frozen-lockfile'], options)
  runPnpm(['run', 'build'], options)
  // A large Markdown library must not increase the browser entry or route chunks.
  const assets = join(target, '.cloudflare/output/v1/workers/default/assets/assets')
  const scripts = (await readdir(assets)).filter(file => file.endsWith('.js'))
  assert.ok(scripts.length > 0)
  for (const file of scripts) {
    assert.doesNotMatch(await readFile(join(assets, file), 'utf8'), /(?:Post|Linked|Release)BodyMarker/, file)
  }

  const server = await startPreview(target, await previewPort())
  try {
    const html = async path => {
      const response = await fetch(server.url + path, { signal: AbortSignal.timeout(15_000) })
      assert.equal(response.status, 200, path)
      return response.text()
    }
    const index = await html('/blog')
    assert.match(index, /PostTitleMarker/)
    assert.doesNotMatch(index, /BodyMarker/)
    const post = await html('/blog/news&notes')
    assert.match(post, /<p>PostBodyMarker<\/p>/)
    assert.doesNotMatch(post, /(?:Linked|Release)BodyMarker/)
    assert.match(await html('/changelog'), /<h2>ReleaseBodyMarker<\/h2>/)
  } finally {
    await server.close()
  }

  // Run both marketing suites without the legacy transform flag removed in Node 26.
  execFileSync(process.execPath, [
    '--import', './tests/media/ts-resolution.mjs', '--test',
    './tests/marketing/contracts.mjs', './tests/marketing/ssr-contracts.mjs',
  ], options)
})

test('P1-1: generated project with real OpenRouter + ttsModel + bookends site.config.json passes both typecheck and deploy:check', async t => {
  const { writePrivate } = await import('../template/media/private-files.mjs')
  const target = await fixture(t)
  const secretsPath = target + '.secrets.json'
  t.after(() => rm(secretsPath, { force: true }))
  create(target, '--name', 'or-typecheck-app', '--modules', 'agent-api,media,commerce')
  const sitePath = join(target, 'site.config.json')
  const site = JSON.parse(await readFile(sitePath, 'utf8'))
  site.media = {
    enabled: true,
    textProvider: 'openrouter',
    openrouterModel: 'openai/gpt-4.1-mini',
    ttsModel: 'qwen-audio-3.1-tts-flash',
    bookends: 'poster',
    units: { 'agent-api': 1 },
  }
  await writeFile(sitePath, JSON.stringify(site, null, 2) + '\n')
  await writePrivate(secretsPath, {
    DEMO_ACCESS_CODE: 'a'.repeat(28),
    SESSION_SECRET: 'b'.repeat(36),
    COMMERCE_AUTH_SECRET: 'c'.repeat(36),
    OPENROUTER_API_KEY: 'sk-or-v1-test-placeholder-only',
  })

  const env = {
    ...process.env,
    STARTER_COMMERCE_ACTIVE: 'true',
    STARTER_COMMERCE_MODE: 'live',
    STARTER_COMMERCE_DB_ID: '11111111-2222-4333-8444-555555555555',
    STARTER_COMMERCE_ORIGIN: 'https://or-typecheck-app.example.workers.dev',
  }
  runPnpm(['install', '--frozen-lockfile'], { cwd: target, env, stdio: 'pipe' })
  runPnpm(['run', 'typecheck'], { cwd: target, env, stdio: 'pipe' })
  const out = runPnpm(['run', 'deploy:check', '--secrets-file', secretsPath], {
    cwd: target,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  assert.match(out, /OPENROUTER_API_KEY/)
  assert.doesNotMatch(out, /BF16_API_KEY/)
  // Node accepts redirect: 'error' even when the deployed Worker would reject it before sending.
  const worker = JSON.parse(await readFile(join(target, '.cloudflare/output/v1/workers/default/worker.config.json'), 'utf8'))
  assert.ok(worker.compatibilityFlags.includes('fetch_redirect_error') || worker.compatibilityDate >= '2026-12-22')
})

async function materializeLegacyV103Project(target, name) {
  create(target, '--name', name, '--modules', 'agent-api,media')
  for (const added of ['src/media/ai/openrouter-text.ts', 'src/media/ai/text-script.ts', 'media/text-provider.ts']) {
    await rm(join(target, added), { force: true })
  }
  await cp(legacyV103MediaFixture, target, { recursive: true, force: true })
}

function runCreateResult(target, ...args) {
  return spawnSync(process.execPath, [fileURLToPath(new URL('create.mjs', import.meta.url)), '--target', target, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

test('P1-A/P2-4: self-contained OpenRouter files compile cleanly across five legacy v1.0.3 variants on repeated --add marketing runs without git history', async t => {
  const selfContainedFiles = ['src/media/ai/openrouter-text.ts', 'src/media/ai/text-script.ts', 'media/text-provider.ts']
  const cases = [
    { label: 'vanilla-v103', mutate: null },
    {
      label: 'custom-openrouter-adapter',
      mutate: async project => {
        const regPath = join(project, 'src/media/ai/registry.ts')
        const source = await readFile(regPath, 'utf8')
        const customSnippet = `
defaultProviderRegistry.registerText('openrouter', () => ({
  name: 'openrouter',
  isReady: () => true,
  generateCopy: async () => ({ script: { copy: 'custom mock copy', scene: 'scene', lines: ['line 1', 'line 2'] }, cost: undefined }),
}))
`
        const updated = source + customSnippet
        await writeFile(regPath, updated)
        return [{ path: regPath, expected: updated }]
      },
    },
    {
      label: 'comment-mentions-openrouter',
      mutate: async project => {
        const regPath = join(project, 'src/media/ai/registry.ts')
        const source = await readFile(regPath, 'utf8')
        const updated = `// Note: evaluating 'openrouter' later; keep legacy MediaEnv for now.\n` + source
        await writeFile(regPath, updated)
        return [{ path: regPath, expected: updated }]
      },
    },
    {
      label: 'subinterface-openrouter-env',
      mutate: async project => {
        const contractsPath = join(project, 'src/media/contracts.ts')
        const contractsSource = await readFile(contractsPath, 'utf8')
        const updatedContracts = contractsSource + `
export interface OpenRouterEnv extends MediaEnv {
  OPENROUTER_API_KEY?: string
  OPENROUTER_MODEL?: string
}
`
        await writeFile(contractsPath, updatedContracts)

        const regPath = join(project, 'src/media/ai/registry.ts')
        const regSource = await readFile(regPath, 'utf8')
        const updatedReg = `import type { OpenRouterEnv } from '../contracts'\n` + regSource + `
defaultProviderRegistry.registerText('openrouter', ({ env }) => ({
  name: 'openrouter',
  isReady: (runtimeEnv = env) => {
    const typed = runtimeEnv as OpenRouterEnv
    return Boolean(typed.OPENROUTER_API_KEY && typed.OPENROUTER_MODEL)
  },
  generateCopy: async () => ({ script: { copy: 'subinterface mock copy', scene: 'scene', lines: ['line 1', 'line 2'] }, cost: undefined }),
}))
`
        await writeFile(regPath, updatedReg)
        return [
          { path: contractsPath, expected: updatedContracts },
          { path: regPath, expected: updatedReg },
        ]
      },
    },
    {
      label: 'merged-non-string-media-env',
      mutate: async project => {
        const contractsPath = join(project, 'src/media/contracts.ts')
        const contractsSource = await readFile(contractsPath, 'utf8')
        const updatedContracts = contractsSource + `
export interface MediaEnv {
  OPENROUTER_API_KEY?: Uint8Array
  OPENROUTER_MODEL?: number
}
`
        await writeFile(contractsPath, updatedContracts)
        return [{ path: contractsPath, expected: updatedContracts }]
      },
    },
  ]

  for (const scenario of cases) {
    const project = await fixture(t)
    await materializeLegacyV103Project(project, `legacy-${scenario.label}`)
    const preserved = scenario.mutate ? await scenario.mutate(project) : []
    runPnpm(['install', '--frozen-lockfile'], { cwd: project, stdio: 'pipe' })
    runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })

    const first = JSON.parse(create(project, '--add', 'marketing'))
    assert.ok(first.written > 0, `${scenario.label}: first --add marketing should write marketing and self-contained files`)
    for (const added of selfContainedFiles) {
      assert.equal(existsSync(join(project, added)), true, `${scenario.label}: ${added} should be added as a self-contained file`)
    }
    for (const item of preserved) {
      assert.equal(await readFile(item.path, 'utf8'), item.expected)
    }
    runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })

    const second = JSON.parse(create(project, '--add', 'marketing'))
    assert.equal(second.written, 0, `${scenario.label}: second --add marketing must be idempotent`)
    for (const item of preserved) {
      assert.equal(await readFile(item.path, 'utf8'), item.expected)
    }
    runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })
  }
})

test('P2: user-owned src/media/ai/openrouter-text.ts is preserved without overwrite, prints notice, and passes typecheck across repeated --add marketing runs', async t => {
  const project = await fixture(t)
  await materializeLegacyV103Project(project, 'legacy-owned-openrouter')
  const customAdapterPath = join(project, 'src/media/ai/openrouter-text.ts')
  const customAdapterContent = `import type { MediaEnv } from '../contracts'
import type { TextProvider } from './contracts'

export interface UserOpenRouterEnv extends MediaEnv {
  OPENROUTER_API_KEY?: string
  OPENROUTER_MODEL?: string
}

export function createUserOpenRouterProvider(env: UserOpenRouterEnv): TextProvider {
  return {
    name: 'openrouter',
    isReady: (runtimeEnv: UserOpenRouterEnv = env) => Boolean(runtimeEnv.OPENROUTER_API_KEY && runtimeEnv.OPENROUTER_MODEL),
    generateCopy: async () => ({ script: { copy: 'user owned copy', scene: 'scene', lines: ['line 1', 'line 2'] }, cost: undefined }),
  }
}
`
  await writeFile(customAdapterPath, customAdapterContent)
  const regPath = join(project, 'src/media/ai/registry.ts')
  const regSource = await readFile(regPath, 'utf8')
  const updatedReg = `import { createUserOpenRouterProvider } from './openrouter-text'\n` + regSource + `
defaultProviderRegistry.registerText('openrouter', ({ env }) => createUserOpenRouterProvider(env))
`
  await writeFile(regPath, updatedReg)

  runPnpm(['install', '--frozen-lockfile'], { cwd: project, stdio: 'pipe' })
  runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })

  const plan = runCreateResult(project, '--add', 'marketing', '--plan')
  assert.equal(plan.status, 0, plan.stderr)
  const planReport = JSON.parse(plan.stdout)
  assert.equal(planReport.conflicts, undefined)
  assert.match(plan.stderr, /Keeping existing customized src\/media\/ai\/openrouter-text\.ts \(not overwritten\)\./)

  const first = runCreateResult(project, '--add', 'marketing')
  assert.equal(first.status, 0, first.stderr)
  assert.ok(JSON.parse(first.stdout).written > 0)
  assert.match(first.stderr, /Keeping existing customized src\/media\/ai\/openrouter-text\.ts \(not overwritten\)\./)
  assert.equal(await readFile(customAdapterPath, 'utf8'), customAdapterContent)
  assert.equal(await readFile(regPath, 'utf8'), updatedReg)
  runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })

  const second = runCreateResult(project, '--add', 'marketing')
  assert.equal(second.status, 0, second.stderr)
  assert.equal(JSON.parse(second.stdout).written, 0)
  assert.match(second.stderr, /Keeping existing customized src\/media\/ai\/openrouter-text\.ts \(not overwritten\)\./)
  assert.equal(await readFile(customAdapterPath, 'utf8'), customAdapterContent)
  runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })
})

test('R4: user-owned src/media/ai/text-script.ts with different exports is preserved while self-contained openrouter-text.ts compiles across repeated --add marketing runs', async t => {
  const project = await fixture(t)
  await materializeLegacyV103Project(project, 'legacy-owned-text-script')
  const customScriptPath = join(project, 'src/media/ai/text-script.ts')
  const customScriptContent = `export function formatUserScript(input: string): string {\n  return input.trim()\n}\n`
  await writeFile(customScriptPath, customScriptContent)

  runPnpm(['install', '--frozen-lockfile'], { cwd: project, stdio: 'pipe' })
  runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })

  const plan = runCreateResult(project, '--add', 'marketing', '--plan')
  assert.equal(plan.status, 0, plan.stderr)
  assert.equal(JSON.parse(plan.stdout).conflicts, undefined)
  assert.match(plan.stderr, /Keeping existing customized src\/media\/ai\/text-script\.ts \(not overwritten\)\./)

  const first = runCreateResult(project, '--add', 'marketing')
  assert.equal(first.status, 0, first.stderr)
  assert.ok(JSON.parse(first.stdout).written > 0)
  assert.match(first.stderr, /Keeping existing customized src\/media\/ai\/text-script\.ts \(not overwritten\)\./)
  assert.equal(await readFile(customScriptPath, 'utf8'), customScriptContent)
  assert.equal(existsSync(join(project, 'src/media/ai/openrouter-text.ts')), true)
  runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })

  const second = runCreateResult(project, '--add', 'marketing')
  assert.equal(second.status, 0, second.stderr)
  assert.equal(JSON.parse(second.stdout).written, 0)
  assert.match(second.stderr, /Keeping existing customized src\/media\/ai\/text-script\.ts \(not overwritten\)\./)
  assert.equal(await readFile(customScriptPath, 'utf8'), customScriptContent)
  runPnpm(['run', 'typecheck'], { cwd: project, stdio: 'pipe' })
})

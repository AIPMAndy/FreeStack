import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { diagnose } from './growth/site.mjs'
import {
  checkBaseRuntimeCompatibility,
  checkCommerceMigrationPairing,
  planSharedBaseUpgrades,
} from './base-upgrade.mjs'
import { planMediaTestUpgrade } from './media-upgrade.mjs'
import { configureProjectChecks, syncModuleLock } from './project-checks.mjs'
import { combinedEntry, combinedFile, configureMediaTypes, configureModules, replaceProjectFile } from './media-install.mjs'
import { compileDesignMarkdown } from '../template/scripts/design-compiler.mjs'
import { resolveDesignMarkdown } from '../template/scripts/design.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const template = join(root, 'template')
const commerceSource = join(root, 'modules', 'commerce')
const marketingSource = join(root, 'modules', 'marketing')
const sandboxSource = join(root, 'modules', 'sandbox')
const paidFeatures = new Set(['commerce', 'credit-packs'])
const generator = 'freestack'
const supportedGenerators = new Set(['freestack', 'a7s-builder', 'a7s-starter'])
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version
const presetFeatures = ['launch-assistant', 'image', 'video', 'tts', 'agent-api', 'media', 'a7s']
const features = {
  'launch-assistant': ['launch-kit.zip', 'launch-copy.txt', 'poster.jpg', 'voiceover.mp3', 'captions.vtt', 'launch-film.mp4', 'launch-film-no-music.mp4'],
  image: ['poster.jpg'],
  video: ['launch-film.mp4', 'launch-film-no-music.mp4', 'captions.vtt'],
  tts: ['voiceover.mp3', 'captions.vtt'],
  'agent-api': ['launch-copy.txt'],
  media: [],
  a7s: [],
  marketing: [],
  sandbox: [],
}

const OPENROUTER_ADDON_FILES = new Set([
  'src/media/ai/openrouter-text.ts',
  'src/media/ai/text-script.ts',
  'media/text-provider.ts',
])

const { values } = parseArgs({
  options: {
    target: { type: 'string' },
    name: { type: 'string' },
    preset: { type: 'string' },
    design: { type: 'string' },
    add: { type: 'string', multiple: true },
    modules: { type: 'string' },
    brief: { type: 'string' },
    plan: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})

function list(value) {
  return (value ?? '').split(',').map(entry => entry.trim()).filter(Boolean)
}

function wantsDownloadMeasurement(brief) {
  return [
    /多少\s*(?:人|用户|访客)\s*(?:(?:已经|真正|实际|成功)\s*)*(?:下载|导出)/,
    /(?:下载|导出)\s*了?\s*(?:几|多少)\s*次|(?:下载|导出)\s*转化率/,
    /\bhow many\s+(?:people|users|visitors)\s+(?:have\s+)?(?:actually\s+)?(?:downloaded|exported)\b/i,
    /\bhow many times\b[^.!?;\n]{0,40}\b(?:downloaded|exported)\b/i,
    /\b(?:how many|number of)\s+(?:downloads|exports)\b|\b(?:download|export)\s+conversion rate\b/i,
  ].some(pattern => pattern.test(brief))
}

function skipsAnalytics(brief) {
  return [
    /(?:不(?:要|用|必|需要|想)?|无需|跳过)\s*(?:(?:接入|启用|加|做)\s*)?(?:(?:任何|下载|导出)\s*)?(?:a7s\b|统计|追踪|跟踪|采集)/i,
    /(?:保留|沿用)\s*(?:现有|已有|原有)\s*的?\s*(?:选择|统计|埋点)/,
    /\b(?:no|without|skip|do not|don't)\s+(?:(?:add|enable|use|integrate)\s+)?(?:(?:any|new|download|export)\s+)?(?:a7s|analytics|tracking)\b/i,
    /\b(?:do not|don't)\s+(?:track|measure|count)\b[^.!?;\n]{0,24}\b(?:downloads?|exports?)\b/i,
    /\b(?:keep|retain)\s+(?:(?:my|our|the)\s+)?(?:existing|current)\s+(?:analytics|tracking|selection)\b/i,
  ].some(pattern => pattern.test(brief))
}

const speech = /\b(?:tts|voice[ -]?overs?|narration|narrate[ds]?|narrating)\b|配音|语音|旁白/i
const mediaFeatures = [
  [/posters?|avatars?|images?|图片|图像|海报|头像/i, 'image'],
  [/videos?|films?|短片|视频/i, 'video'],
  [speech, 'tts'],
]
// Captions can be part of a list, but never imply a voice track.
const mediaTerm = new RegExp([...mediaFeatures.map(([pattern]) => pattern.source), 'captions?|字幕'].join('|'), 'gi')
const omit = /(?:\b(?:no|without|skip|not|non|neither|don['’]t)[ -]+(?:(?:add|use|generate|include|any|a|an)\s+)*|(?:不(?:要|用|必|需要|带|加|含)?|无(?:需)?|跳过)\s*(?:任何|生成|添加)?\s*)$/i
const listJoin = /^[ \t]*(?:[,，、/&]|[,，]?[ \t]*(?:and|or|nor|和|或|与|及|以及))[ \t]*$/i

function requestedMedia(brief) {
  let end = 0
  let omitted = false
  let downloading = false
  return brief.replace(mediaTerm, (term, offset) => {
    const gap = brief.slice(end, offset)
    end = offset + term.length
    // Only a bare conjunction carries the previous intent. A new command
    // or contrast starts its own scope, including “but narrate …”.
    const linked = listJoin.test(gap) && !/^narrate$/i.test(term)
    omitted = omit.test(gap) || (linked && omitted)
    const clause = gap.split(/[.!?;,。！？；，\n]|\b(?:but|then)\b|但|然后/i).at(-1)
    const sameObject = linked || /^\s*(?:with|的)?\s*$/i.test(gap)
    downloading = /\bdownload\b|下载/i.test(clause) || (sameObject && downloading)
    return omitted || (downloading && speech.test(term)) ? ' ' : term
  })
}

function wantsMarketing(brief) {
  const skip = /(?:不(?:要|用|必|需要|带|加)?|无需|跳过)\s*(?:官网|落地页|着陆页|营销|定价页|博客|候补名单|更新日志)|\b(?:no|without|skip|don't|do not)\s+(?:a\s+)?(?:marketing|landing\s+page|pricing\s+page|blog|changelog|waitlist|newsletter)\b/i
  if (skip.test(brief)) return false
  return /(?:官网(?:落地页)?|落地页|着陆页|营销(?:页|外壳|站点)?|定价页|价格页|博客|更新日志|候补名单|等待名单|邮件订阅|\b(?:landing\s+page|pricing\s+page|marketing\s+(?:site|shell|pages?)|blog|changelog|waitlist|newsletter)\b)/i.test(brief)
}

function wantsSandbox(brief) {
  const terms =
    '(?:代码沙箱|容器沙箱|沙箱|代码执行|代码解释器|隔离执行|\\b(?:code\\s+sandbox|container\\s+sandbox|sandbox|code\\s+interpreter|code\\s+execution|container\\s+execution|isolated\\s+execution)\\b)'
  const skip = new RegExp(
    `(?:不(?:要|用|必|需要|带|加|含)?|无(?:需)?|跳过)\\s*${terms}|\\b(?:no|without|skip|don['’]t|do not)\\s+(?:a\\s+|an\\s+|any\\s+)?${terms}`,
    'i',
  )
  if (skip.test(brief)) return false
  return new RegExp(terms, 'i').test(brief)
}

function infer(brief) {
  const analyticsAllowed = !skipsAnalytics(brief)
  const explicitAnalytics = analyticsAllowed && [
    /\b(?:a7s|analytics|user\s+behavior|behavior\s+analytics)\b/i,
    /(?:接入|启用|加|要|看)\s*(?:统计|网站分析)|(?:访问|下载|导出|转化)\s*(?:统计|分析)|用户行为|行为分析/,
    /(?:^|[。！？；，、\n])\s*统计\s*(?=$|[。！？；，、\n])/,
  ].some(pattern => pattern.test(brief))
  const measureDownloads = analyticsAllowed && wantsDownloadMeasurement(brief)
  const media = requestedMedia(brief)
  const inferred = mediaFeatures.filter(([pattern]) => pattern.test(media)).map(([, feature]) => feature)
  for (const [pattern, feature] of [
    [/agent api|agent 接口/i, 'agent-api'],
    [/real media|live generation|真实生成|真实媒体/i, 'media'],
    [/checkout|paid subscriptions?|billing|接入支付|付费订阅|结账/i, 'commerce'],
    [/credit packs?|积分包/i, 'credit-packs'],
  ]) {
    if (pattern.test(brief)) inferred.push(feature)
  }
  if (wantsMarketing(brief)) inferred.push('marketing')
  if (wantsSandbox(brief)) inferred.push('sandbox')
  if (explicitAnalytics || measureDownloads) inferred.push('a7s')
  if (/launch assistant|发布助手|リリースアシスタント|出시 도우미/i.test(brief)) {
    const core = explicitAnalytics ? presetFeatures : ['launch-assistant']
    return [...new Set([...core, ...inferred.filter(feature => feature === 'a7s' || feature === 'media' || feature === 'marketing' || feature === 'sandbox' || paidFeatures.has(feature))])]
  }
  return inferred
}

async function exists(path) {
  try { return await lstat(path) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function readJson(path) {
  if (!(await exists(path))?.isFile()) return null
  return JSON.parse(await readFile(path, 'utf8'))
}

const ALLOWED_DOT_DIRS = new Set(['.github', '.agents', '.claude'])

async function filesUnder(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (entry.isDirectory() && ((entry.name.startsWith('.') && !ALLOWED_DOT_DIRS.has(entry.name)) || ['node_modules', 'dist', 'test-results', 'playwright-report', '__pycache__'].includes(entry.name))) continue
    if (entry.name === '.DS_Store' || (entry.name.startsWith('.dev.vars') && entry.name !== '.dev.vars.example') ||
        entry.name.startsWith('.env') || entry.name.endsWith('.secrets.json')) continue
    // Map keys and module contracts use '/', including on Windows.
    const relative = posix.join(prefix, entry.name)
    if (entry.isDirectory()) files.push(...await filesUnder(join(directory, entry.name), relative))
    else if (entry.isFile()) files.push(relative)
  }
  return files.sort()
}

async function checkPath(target, path) {
  let cursor = target
  for (const part of path.split('/')) {
    cursor = join(cursor, part)
    const item = await exists(cursor)
    if (item?.isSymbolicLink()) throw new Error(`Refusing symbolic link: ${path}`)
  }
}

function defaultWorkerName(target) {
  const slug = basename(target).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const start = /^[a-z]/.test(slug) ? slug : slug ? 'studio-' + slug : 'launch-studio'
  const prefix = start.slice(0, 48).replace(/-+$/, '')
  return prefix + '-' + randomBytes(6).toString('hex')
}

function sourceRevision() {
  try { return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }
  catch { return 'archive' }
}

async function create() {
  if (values.help) {
    process.stdout.write('pnpm create:starter --target PATH [--preset launch-assistant | --modules image,video,tts,agent-api,a7s,media,marketing,sandbox,commerce,credit-packs | --brief FILE] [--design SLUG] [--add MODULE] [--name WORKER] [--plan]\n')
    return
  }
  if (!values.target) throw new Error('Set --target to an empty or previously generated directory.')
  if (values.preset && values.preset !== 'launch-assistant') throw new Error('Unknown preset.')
  const target = resolve(values.target)
  const existing = await exists(target)
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new Error('Target must be a directory.')
  const entries = existing ? (await readdir(target)).filter(name => name !== '.git' && name !== '.DS_Store') : []
  const markerPath = join(target, 'starter.json')
  if ((await exists(markerPath))?.isSymbolicLink()) throw new Error('Refusing symbolic link: starter.json')
  const metadata = await readJson(markerPath)
  const fromStarter = supportedGenerators.has(metadata?.generator)
  const briefPath = values.brief ? resolve(values.brief) : null
  const brief = briefPath ? await readFile(briefPath, 'utf8') : null
  const onlyBrief = entries.length === 1 && briefPath === join(target, entries[0]) &&
    entries[0].toLowerCase().endsWith('.md') && (await exists(briefPath))?.isFile()
  const automatic = values.preset ? presetFeatures : brief ? infer(brief) : []
  const selected = [...new Set([...(values.modules === undefined ? automatic : list(values.modules)), ...(values.add ?? []).flatMap(list)])]
  for (const feature of selected) {
    if (!Object.hasOwn(features, feature) && !paidFeatures.has(feature)) throw new Error(`Unknown module: ${feature}`)
  }
  if (entries.length && !onlyBrief && !fromStarter) {
    const plan = { ...await diagnose(target), modules: selected }
    process.stdout.write(JSON.stringify(plan, null, 2) + '\n')
    if (!values.plan) throw new Error('Existing project detected. Review its plan with --plan and integrate into the existing framework.')
    return
  }
  const name = values.name ?? metadata?.name ?? defaultWorkerName(target)
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(name) || name.endsWith('-')) throw new Error('Worker name must be kebab-case with at most 63 characters.')
  if (fromStarter && name !== metadata.name) throw new Error('Use the generated project name. Edit the Cloudflare config explicitly to rename a Worker.')
  const assets = new Set(selected.flatMap(feature => features[feature] ?? []))
  if (assets.size) assets.add('MEDIA-LICENSE.txt')
  const alreadyInstalled = async feature => {
    const marker = 'src/features/installed/' + feature + '.ts'
    await checkPath(target, marker)
    return Boolean((await exists(join(target, marker)))?.isFile())
  }
  const withMedia = selected.includes('media') || await alreadyInstalled('media')
  const withMarketing = selected.includes('marketing') || await alreadyInstalled('marketing')
  const withSandbox = selected.includes('sandbox') || await alreadyInstalled('sandbox')
  const withLaunch = selected.includes('launch-assistant') || await alreadyInstalled('launch-assistant')
  await checkPath(target, 'src/commerce/entry.ts')
  const installCommerce = selected.some(feature => paidFeatures.has(feature))
  const withCommerce = installCommerce || Boolean((await exists(join(target, 'src/commerce/entry.ts')))?.isFile())
  if (installCommerce && !(await exists(commerceSource))?.isDirectory()) {
    throw new Error('This FreeStack checkout does not have the Commerce module.')
  }
  if (selected.includes('marketing') && !(await exists(marketingSource))?.isDirectory()) {
    throw new Error('This FreeStack checkout does not have the Marketing module.')
  }
  if (selected.includes('sandbox') && !(await exists(sandboxSource))?.isDirectory()) {
    throw new Error('This FreeStack checkout does not have the Sandbox module.')
  }
  const commerceInstaller = installCommerce ? await import('./commerce-install.mjs') : null
  const outputs = new Map()
  const replacements = new Map()
  const starter = fromStarter ? metadata : { generator, version, name, source: sourceRevision() }
  outputs.set('starter.json', JSON.stringify(starter, null, 2) + '\n')
  outputs.set('src/starter-meta.ts', 'export const starter = ' + JSON.stringify(starter, null, 2) + '\n')
  // An additive install keeps a previous site's home. Don't give that site
  // browser checks for a different rendering and input contract.
  const home = 'src/routes/index.tsx'
  await checkPath(target, home)
  const retainHome = fromStarter && (await exists(join(target, home)))?.isFile() &&
    !(await readFile(join(target, home))).equals(await readFile(join(template, home)))
  const homepageChecks = new Set(['appearance', 'entry-links', 'handoff'].map(name => posix.join('tests', name + '.spec.ts')))
  const commerceE2eScripts = ['test:e2e:commerce', 'test:e2e:commerce:mock', 'test:e2e:commerce:sandbox', 'test:e2e:commerce:cleanup']
  for (const relative of await filesUnder(template)) {
    if (retainHome && homepageChecks.has(relative)) continue
    if (!withCommerce && (relative === 'playwright.commerce.config.ts' || relative.startsWith('tests/e2e-commerce/'))) continue
    if (['starter.json', 'src/starter-meta.ts', 'media/route.tsx.template'].includes(relative) || relative.startsWith('src/features/installed/')) continue
    if (['media/render.py', 'media/Dockerfile', 'media/.dockerignore', 'tests/media/render_test.py'].includes(relative) && !(withMedia && withLaunch)) continue
    if (relative.startsWith('public/sample/') && !assets.has(relative.slice('public/sample/'.length))) continue
    const input = await readFile(join(template, relative))
    if (relative === 'package.json') {
      const value = JSON.parse(input.toString('utf8'))
      value.name = name
      if (!withCommerce && value.scripts) {
        for (const scriptKey of commerceE2eScripts) delete value.scripts[scriptKey]
      }
      outputs.set(relative, JSON.stringify(value, null, 2) + '\n')
    } else {
      outputs.set(relative, input)
    }
  }
  async function updateOutput(path, edit) {
    await checkPath(target, path)
    const previous = (await exists(join(target, path))) ? await readFile(join(target, path)) : undefined
    const baseSource = replacements.has(path) ? outputs.get(path) : (previous ?? outputs.get(path))
    const next = Buffer.from(edit((baseSource ?? Buffer.alloc(0)).toString('utf8')))
    outputs.set(path, next)
    if (previous && !previous.equals(next)) replacements.set(path, previous)
  }
  // Compute the expected final __root.tsx for the combined target module set (existing U added)
  // BEFORE planning shared-base upgrades so adding non-Commerce modules (e.g. `--add a7s`)
  // never strips CommerceNavigation from an already-installed Commerce project.
  if (withCommerce && outputs.has('src/routes/__root.tsx')) {
    const { mountCommerceNavigation } = commerceInstaller ?? await import('./commerce-install.mjs')
    outputs.set('src/routes/__root.tsx', Buffer.from(mountCommerceNavigation(outputs.get('src/routes/__root.tsx').toString('utf8'))))
  }
  const keptCustomNotes = []
  let baseUpgrades = []
  let baseConflicts = []
  if (fromStarter) {
    const runtimeConflicts = await checkBaseRuntimeCompatibility({ target, checkPath })
    const plan = await planSharedBaseUpgrades({
      target,
      outputs,
      replacements,
      features: { withMarketing, withCommerce, withMedia, addingMarketing: selected.includes('marketing') },
      checkPath,
    })
    keptCustomNotes.push(...plan.notes)
    baseUpgrades = plan.upgrades
    baseConflicts = [...runtimeConflicts, ...plan.conflicts]
    // Never inject newer Commerce migrations into an existing Commerce project when only adding
    // non-Commerce modules (e.g. `--add marketing`), keeping legacy runtime code and migrations paired.
  }
  if (commerceInstaller) {
    for (const relative of await filesUnder(commerceSource)) {
      outputs.set(relative, await readFile(join(commerceSource, relative)))
    }
    await updateOutput('package.json', content => configureProjectChecks(commerceInstaller.addCommerceDependency(content), {
      commerce: true, media: withMedia, marketing: withMarketing, sandbox: withSandbox,
    }))
    await updateOutput('tsconfig.json', commerceInstaller.addCommerceTypes)
    await updateOutput('src/routes/__root.tsx', commerceInstaller.mountCommerceNavigation)
  } else if (selected.includes('media') || selected.includes('marketing') || selected.includes('sandbox')) {
    await updateOutput('package.json', content => configureProjectChecks(content, {
      commerce: withCommerce, media: withMedia, marketing: withMarketing, sandbox: withSandbox,
    }))
    if (selected.includes('media')) await updateOutput('tsconfig.json', configureMediaTypes)
    if (withCommerce && replacements.has('src/routes/__root.tsx')) {
      const { mountCommerceNavigation } = await import('./commerce-install.mjs')
      await updateOutput('src/routes/__root.tsx', mountCommerceNavigation)
    }
  }
  if (selected.includes('marketing')) {
    for (const relative of await filesUnder(marketingSource)) {
      outputs.set(relative, await readFile(join(marketingSource, relative)))
    }
  }
  if (selected.includes('sandbox')) {
    for (const relative of await filesUnder(sandboxSource)) {
      outputs.set(relative, await readFile(join(sandboxSource, relative)))
    }
  }
  if (installCommerce || selected.includes('media')) {
    const manifest = JSON.parse(outputs.get('package.json').toString('utf8'))
    await updateOutput('pnpm-lock.yaml', content => syncModuleLock(content, manifest, { commerce: withCommerce }))
  }
  if (withMedia) outputs.set('src/routes/media.tsx', await readFile(join(template, 'media/route.tsx.template')))
  if (withMedia && withCommerce) outputs.set(combinedFile, combinedEntry)
  if (installCommerce || selected.includes('media')) {
    await updateOutput('cloudflare.config.ts', config => configureModules(config, {
      media: withMedia, commerce: withCommerce,
    }, commerceInstaller?.configureCommerce))
  }
  for (const feature of selected.filter(feature => Object.hasOwn(features, feature))) {
    outputs.set(`src/features/installed/${feature}.ts`, 'export {}\n')
  }
  let designSummary
  if (values.design !== undefined) {
    const slug = values.design.trim()
    if (!slug) throw new Error('Set --design to a valid pure-MIT DESIGN.md slug (for example: vercel, apple, claude, airbnb, supabase, wise, ibm, clickhouse, posthog, resend).')
    const resolvedDesign = await resolveDesignMarkdown(slug, { preferCurated: true })
    const compiledDesign = compileDesignMarkdown(resolvedDesign.markdown, { slug, presetId: 'design-md' })
    await updateOutput('DESIGN.md', () => resolvedDesign.markdown)
    await updateOutput('src/styles/design-tokens.css', () => compiledDesign.css)
    await updateOutput('site.config.json', content => {
      const parsedSite = JSON.parse(content)
      parsedSite.theme = {
        ...(parsedSite.theme && typeof parsedSite.theme === 'object' ? parsedSite.theme : {}),
        preset: 'design-md',
        designSlug: slug,
        mode: compiledDesign.defaultMode,
      }
      return JSON.stringify(parsedSite, null, 2) + '\n'
    })
    designSummary = {
      slug,
      name: resolvedDesign.entry.name,
      mode: compiledDesign.defaultMode,
      source: resolvedDesign.source,
      radius: `${compiledDesign.radius}px`,
    }
  }
  for (const file of assets) {
    if (!outputs.has('public/sample/' + file)) throw new Error(`Sample file missing: ${file}`)
  }
  if (fromStarter) {
    await checkPath(target, 'package.json')
    if (replacements.has('package.json') || !(await exists(join(target, 'package.json')))) {
      await planMediaTestUpgrade({
        target, outputs, replacements, checkPath, upgrades: baseUpgrades, conflicts: baseConflicts,
      })
    }
  }
  const skip = []
  for (const path of outputs.keys()) {
    await checkPath(target, path)
    const existing = await exists(join(target, path))
    if (existing && !replacements.has(path)) {
      skip.push(path)
      if (OPENROUTER_ADDON_FILES.has(path) && existing.isFile()) {
        const existingBytes = await readFile(join(target, path))
        if (!existingBytes.equals(Buffer.from(outputs.get(path)))) {
          keptCustomNotes.push(`Keeping existing customized ${path} (not overwritten).`)
        }
      }
    }
  }
  const kept = new Set(skip)
  const pending = [...outputs.keys()].filter(path => !kept.has(path))
  if (fromStarter && installCommerce) {
    const pairingConflicts = await checkCommerceMigrationPairing({ target, outputs, replacements, checkPath })
    baseConflicts.push(...pairingConflicts)
  }
  if (!values.plan && baseConflicts.length > 0) {
    const details = baseConflicts
      .map(item => `- ${item.path} (missing: ${item.missing.join(', ')}): ${item.guidance}`)
      .join('\n')
    throw new Error(`Incompatible customized base files detected. Resolve before adding modules:\n${details}`)
  }
  let written = 0
  if (!values.plan) {
    await mkdir(target, { recursive: true })
    const physical = await realpath(target)
    const ordered = pending.filter(path => path !== 'cloudflare.config.ts')
    if (pending.includes('cloudflare.config.ts')) ordered.push('cloudflare.config.ts')
    for (const path of ordered) {
      await checkPath(physical, path)
      const destination = join(physical, path)
      await mkdir(dirname(destination), { recursive: true })
      // Exclusive creation keeps retries and parallel runs from overwriting a file.
      try {
        if (commerceInstaller) {
          if (await commerceInstaller.publishFile(destination, Buffer.from(outputs.get(path)), replacements.get(path))) written++
          else skip.push(path)
        } else {
          const previous = replacements.get(path)
          if (previous) await replaceProjectFile(destination, outputs.get(path), previous)
          else await writeFile(destination, outputs.get(path), { flag: 'wx' })
          written++
        }
      }
      catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (path === 'starter.json') {
          const concurrent = await readJson(destination)
          if (!supportedGenerators.has(concurrent?.generator) || concurrent.name !== name ||
              concurrent.source !== starter.source || concurrent.version !== starter.version) {
            throw new Error('Another run initialized this project. Re-run to use its recorded settings.')
          }
        }
        skip.push(path)
      }
    }
  }
  const commerceStart = installCommerce ? {
    account: '/account',
    localPreview: 'node commerce/local.mjs',
    guide: 'commerce/setup.md',
    guideZh: 'commerce/setup.zh-CN.md',
    homeNavigation: outputs.get('src/routes/__root.tsx').includes('<CommerceNavigation'),
  } : undefined
  for (const note of keptCustomNotes) {
    process.stderr.write(note + '\n')
  }
  process.stdout.write(JSON.stringify({
    project: name,
    source: starter.source,
    modules: selected,
    [values.plan ? 'wouldWrite' : 'written']: values.plan ? pending.length : written,
    kept: skip.length,
    ...(baseUpgrades.length ? { upgrades: baseUpgrades } : {}),
    ...(baseConflicts.length ? { conflicts: baseConflicts } : {}),
    ...(designSummary ? { design: designSummary } : {}),
    commerce: commerceStart,
  }) + '\n')
  if (values.plan && baseConflicts.length > 0) {
    process.exitCode = 1
  }
}

try { await create() }
catch (error) {
  process.stderr.write(error.message + '\n')
  process.exitCode = 1
}

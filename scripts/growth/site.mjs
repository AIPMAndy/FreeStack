import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { inspectTags, siteKeyPattern, tagStatus } from './tags.mjs'

export const setupGuide = 'https://a7s.ai/agent.md'
export const sampleEvent = 'demo_sample_ready'
export const exportEvent = 'asset_download_success'
const reserved = new Set(['pageview', 'revenue', 'visitor', 'outbound', 'file_download', 'form_submit', 'engagement'])
const marker = '// Starter-generated a7S adapter '
const excluded = new Set(['node_modules', 'dist', 'build', 'vendor', 'coverage', 'fixtures', 'private'])
const signals = {
  'Google Analytics': /\bgtag\s*\(|googletagmanager\.com/i,
  Plausible: /plausible\.io\/js|\bplausible\s*\(/i,
  PostHog: /\bposthog\b/i,
  Umami: /\bumami\b/i,
  Mixpanel: /\bmixpanel\b/i,
  'Cloudflare Web Analytics': /cloudflareinsights\.com/i,
}
const hooks = /\b(?:track|gtag|capture|generate|checkout|download|signUp)\s*\(|\ba7s-event\b/i

async function stat(path) {
  try { return await lstat(path) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

export function publicDomain(domain) {
  if (typeof domain !== 'string' || domain.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(domain) ||
      /\.(?:localhost|local|internal|lan|test|invalid|example|onion)$/i.test(domain)) {
    throw new Error('Use the registered DNS hostname of an isolated deployed site, without a scheme, port or path.')
  }
  return domain.toLowerCase()
}

export function eventName(value) {
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(value ?? '') || reserved.has(value)) {
    throw new Error('Choose a stable lower_snake_case custom event name.')
  }
  return value
}

async function localFile(root, relative) {
  if (!relative || relative.split('/').some(part => !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(part))) {
    throw new Error('Use a project-relative path through ordinary directories.')
  }
  let path = root
  for (const part of relative.split('/')) {
    path = join(path, part)
    if ((await stat(path))?.isSymbolicLink()) throw new Error('Project configuration cannot be edited through a symbolic link.')
  }
  return path
}

async function contents(path) {
  const item = await stat(path)
  if (!item) return null
  if (!item.isFile() || item.size > 256 * 1024) throw new Error('Expected a small, ordinary project file.')
  return readFile(path, 'utf8')
}

function jsonObject(value) {
  try { return value === null ? {} : JSON.parse(value) }
  catch { throw new Error('Project JSON could not be parsed. Inspect it locally.') }
}

async function inspect(target) {
  const root = resolve(target)
  if (!(await stat(root))?.isDirectory()) throw new Error('The target must be an existing directory.')
  const manifest = jsonObject(await contents(await localFile(root, 'package.json')))
  const deps = { ...manifest?.dependencies, ...manifest?.devDependencies }
  const framework = deps.next ? 'Next.js' : deps['@tanstack/react-start'] ? 'TanStack Start'
    : deps.astro ? 'Astro' : deps.nuxt ? 'Nuxt' : deps['@sveltejs/kit'] ? 'SvelteKit'
      : deps.vite ? 'Vite' : (await stat(join(root, 'index.html')))?.isFile() ? 'Static HTML' : 'Existing project'
  const starter = ['freestack', 'a7s-builder', 'a7s-starter'].includes(jsonObject(await contents(await localFile(root, 'starter.json')))?.generator)
  const analytics = new Set()
  const mounts = []
  const usages = []
  const review = []
  let inspected = 0
  let scanned = 0
  let truncated = false

  async function scan(directory, depth) {
    if (depth > 8) { truncated = true; return }
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name.startsWith('.') || excluded.has(entry.name)) continue
      if (++inspected > 2000) { truncated = true; return }
      const path = join(directory, entry.name)
      if (entry.isDirectory()) { await scan(path, depth + 1); continue }
      if (!/\.(?:[cm]?[jt]sx?|html|vue|svelte|astro|php|erb|liquid)$/i.test(entry.name) ||
          /(?:^|[.-])(?:spec|test|min|secret|credential|env)(?:[.-]|$)/i.test(entry.name)) continue
      if (entry.isSymbolicLink()) { truncated = true; continue }
      if (!entry.isFile()) continue
      const item = await stat(path)
      if (!item?.isFile() || item.size > 128 * 1024) { truncated = true; continue }
      if (++scanned > 300) { truncated = true; return }
      const body = (await contents(path)) ?? ''
      const relative = path.slice(root.length + 1)
      for (const [provider, pattern] of Object.entries(signals)) {
        if (pattern.test(body)) analytics.add(provider)
      }
      if (!(starter && relative === 'src/analytics.ts')) {
        const managed = managedConfig(body)
        if (managed) {
          if (managed.config) mounts.push({ file: relative, line: 2, kind: 'managed', key: managed.config.siteKey })
        } else {
          const tags = inspectTags(body, relative)
          mounts.push(...tags.mounts)
          if (tags.usage) usages.push(tags.usage)
        }
      }
      if (review.length < 12 && (hooks.test(body) || /layout\.|index\.html$|__root\./.test(entry.name))) {
        review.push(relative)
      }
    }
  }

  await scan(root, 0)
  if (mounts.length === 0) mounts.push(...usages)
  const a7s = tagStatus(mounts, truncated)
  if (mounts.length > 0) analytics.add('a7s')
  const config = starter ? jsonObject(await contents(await localFile(root, 'site.config.json'))) : null
  if (config?.analytics?.enabled) analytics.add('a7s')
  let collection = analytics.has('a7s') ? 'source_signal_detected' : 'no_source_signal'
  if (starter) {
    collection = !config?.analytics?.enabled ? 'disabled' : 'configuration_requires_review'
    if (config?.analytics?.enabled && config.analytics.domain && siteKeyPattern.test(config.analytics.siteKey ?? '')) {
      collection = 'configured_for_hostname'
    }
  }
  const plan = {
    project: framework,
    starter,
    change: 'preserve project',
    source: 'local_source',
    analytics: [...analytics],
    collection,
    a7s,
    review,
    scan: truncated ? 'partial' : 'bounded',
    next: a7s.next,
    guide: setupGuide,
  }
  return { mounts, truncated, plan }
}

export async function diagnose(target) {
  return (await inspect(target)).plan
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

function adapter(config) {
  const source = `const config = ${JSON.stringify(config)}
const sent = new Set()
let tracker

export function start(consent) {
  if (!config || consent !== true || location.protocol !== 'https:' || location.hostname !== config.domain) return false
  if (tracker) return window.a7s === tracker
  if (window.a7s || document.querySelector('script[src*="//a7s.ai/js/a7s"], script[data-starter-a7s]')) return false
  const queue = (...args) => queue.q.push(args)
  queue.q = []
  window.a7s = queue
  const script = document.createElement('script')
  script.src = 'https://a7s.ai/js/a7s.js'
  script.defer = true
  script.dataset.site = config.siteKey
  script.dataset.starterA7s = ''
  if (config.cookieless) script.dataset.cookieless = ''
  tracker = queue
  script.addEventListener('load', () => { tracker = window.a7s }, { once: true })
  document.head.append(script)
  return true
}

export function track(name, operationKey) {
  if (!tracker || window.a7s !== tracker || !config.events.includes(name) || typeof operationKey !== 'string' || !operationKey) return
  const key = JSON.stringify([name, operationKey])
  if (sent.has(key)) return
  try {
    tracker(name)
    sent.add(key)
  } catch { /* Analytics is optional. */ }
}
`
  return marker + digest(source) + '\n' + source
}

function managedConfig(value) {
  if (!value?.startsWith(marker)) return null
  const newline = value.indexOf('\n')
  if (value.slice(marker.length, newline) !== digest(value.slice(newline + 1))) return null
  const literal = value.slice(newline + 1).match(/^const config = ([^\n]+)/)?.[1]
  if (!literal) return null
  try {
    const config = JSON.parse(literal)
    return config === null || siteKeyPattern.test(config?.siteKey ?? '') ? { config } : null
  } catch { return null }
}

async function atomicWrite(path, value, original) {
  if (value === original) return false
  await mkdir(dirname(path), { recursive: true })
  const temporary = join(dirname(path), '.starter-a7s-' + randomUUID())
  try {
    await writeFile(temporary, value, { flag: 'wx' })
    if (original === null) {
      try { await link(temporary, path) }
      catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (await contents(path) === value) return false
        throw new Error('This file changed during setup. Preview the latest version and retry.')
      }
    } else {
      const latest = await contents(path)
      if (latest === value) return false
      if (latest !== original) throw new Error('This file changed during setup. Preview the latest version and retry.')
      await rename(temporary, path)
    }
    return true
  } finally {
    await rm(temporary, { force: true })
  }
}

export function funnelLink(siteKey, events, landing = '/') {
  if (!/^\/[a-z0-9/_-]*$/i.test(landing) || landing.startsWith('//')) throw new Error('Choose the exact landing path without parameters.')
  const steps = ['page:' + landing, ...events.map(event => 'event:' + event)]
  if (steps.length < 2 || steps.length > 8) throw new Error('Choose one to seven events for the main funnel.')
  const params = new URLSearchParams([['site', siteKey], ['name', 'Product activation'], ...steps.map(step => ['step', step])])
  return { steps, save: 'https://a7s.ai/dashboard#new-funnel?' + params.toString(), status: 'awaiting_owner_save' }
}

function settingDifferences(current, proposed, fields) {
  return fields.filter(field => JSON.stringify(current[field]) !== JSON.stringify(proposed[field]))
}

function settingsConflict(file, fields) {
  return {
    status: 'existing_configuration_requires_review', written: false, file, fields,
    next: 'Review these fields against the authorized A7s Analytics Install page. Keep the existing settings or explicitly edit the reviewed configuration before retrying.',
  }
}

function reuseTag(tag, options, diagnosis) {
  publicDomain(options.domain)
  if (!siteKeyPattern.test(options.siteKey ?? '')) {
    return { ...diagnosis, status: 'existing_site_key_required', written: false }
  }
  const fields = []
  if (tag.key !== options.siteKey) fields.push('siteKey')
  if (options.cookieless !== undefined && options.cookieless !== String(tag.cookieless)) fields.push('cookieless')
  if (fields.length) return { ...diagnosis, status: 'conflicting_a7s_configuration', written: false, fields }
  return { ...diagnosis, status: 'reuse_existing_a7s', written: false }
}

export async function configure(target, options) {
  const root = resolve(target)
  const { plan, mounts, truncated } = await inspect(root)
  const decision = options.decision
  if (decision === 'skip') return { status: 'skipped', written: false, analytics: plan.analytics }
  if (decision !== 'authorize' && decision !== 'disable') throw new Error('Choose authorize, skip or disable.')
  let adapterPath
  let existingAdapter
  let managed
  let settingsPath
  let originalSettings
  let settings
  if (plan.starter) {
    settingsPath = await localFile(root, 'site.config.json')
    originalSettings = await contents(settingsPath)
    settings = jsonObject(originalSettings)
    if (!settings?.analytics) throw new Error('Inspect the existing analytics settings before applying the upgrade.')
  } else if (options.tagFile) {
    if (!options.tagFile.endsWith('.mjs')) throw new Error('Choose a new project-relative --tag-file ending in .mjs and review its import path.')
    adapterPath = await localFile(root, options.tagFile)
    if (!adapterPath.startsWith(root + sep)) throw new Error('Choose an adapter within the project.')
    existingAdapter = await contents(adapterPath)
    managed = managedConfig(existingAdapter)
  }
  const enabling = decision === 'authorize'
  const extraMounts = mounts.filter(tag => tag.kind !== 'managed' || tag.file !== options.tagFile)
  if (existingAdapter && !managed) return { status: 'preserved_existing_file', written: false, file: options.tagFile, a7s: plan.a7s,
    next: 'Review and manage this customized adapter in the existing project.' }
  if (enabling && (extraMounts.length || truncated)) {
    const diagnosis = tagStatus(mounts, truncated)
    if (diagnosis.status === 'single_static_tag') return reuseTag(mounts[0], options, diagnosis)
    return {
      ...diagnosis,
      status: diagnosis.status === 'managed_a7s_adapter' ? 'existing_a7s_adapter_path_required' : diagnosis.status,
      next: diagnosis.status === 'managed_a7s_adapter'
        ? 'Pass --tag-file with the existing adapter path shown here; use its authorized hostname.' : diagnosis.next,
      written: false,
    }
  }
  if (!plan.starter && !adapterPath) {
    return { ...plan.a7s, status: 'a7s_adapter_path_required', written: false,
      next: 'Use --tag-file to identify the FreeStack adapter. For a hand-written installation, manage the listed tags and consent in the existing site.' }
  }
  if (plan.starter && enabling && !(await stat(await localFile(root, 'src/features/installed/a7s.ts')))?.isFile()) {
    return { status: 'a7s_module_required', written: false, next: 'Run pnpm create:starter --target <project> --add a7s, preview, then repeat authorization.' }
  }
  let config = null
  if (enabling) {
    const domain = publicDomain(options.domain)
    const current = settings?.analytics ?? managed?.config
    const configuredKey = current?.siteKey
    const siteKey = options.siteKey ?? configuredKey
    if (!siteKeyPattern.test(siteKey ?? '')) {
      if (configuredKey) return settingsConflict(settingsPath ? 'site.config.json' : options.tagFile, ['siteKey'])
      return { status: 'public_site_key_required', written: false, registration: 'https://a7s.ai/dashboard/sites/new?domain=' + encodeURIComponent(domain) }
    }
    const cookieless = options.cookieless ?? (configuredKey ? String(current.cookieless) : undefined)
    if (!['true', 'false'].includes(cookieless)) throw new Error('Match the Cookieless setting from the authorized site.')
    const events = plan.starter ? [sampleEvent, exportEvent]
      : options.events === undefined && current?.events ? current.events : [...new Set((options.events ?? '').split(',').map(eventName))]
    config = { enabled: true, domain, siteKey, cookieless: cookieless === 'true', events }
  }

  const funnel = enabling ? funnelLink(config.siteKey, config.events, options.landing) : undefined
  if (plan.starter) {
    if (enabling && settings.analytics.siteKey) {
      const fields = settingDifferences(settings.analytics, config, ['siteKey', 'cookieless', ...(settings.analytics.domain ? ['domain'] : [])])
      if (fields.length) return settingsConflict('site.config.json', fields)
    }
    const next = enabling ? {
      ...settings.analytics, enabled: true, domain: config.domain, siteKey: config.siteKey, cookieless: config.cookieless,
    } : { ...settings.analytics, enabled: false }
    if (JSON.stringify(next) === JSON.stringify(settings.analytics)) {
      return { status: enabling ? 'configured' : 'disabled', written: false, funnel }
    }
    const written = await atomicWrite(settingsPath, JSON.stringify({ ...settings, analytics: next }, null, 2) + '\n', originalSettings)
    return { status: enabling ? 'configured' : 'disabled', written, funnel }
  }

  if (!enabling && !existingAdapter) return { status: 'disabled', written: false }
  const next = adapter(config)
  if (enabling && managed?.config) {
    const fields = settingDifferences(managed.config, config, ['domain', 'siteKey', 'cookieless', 'events'])
    if (fields.length) return settingsConflict(options.tagFile, fields)
    return { status: 'adapter_ready_for_integration', written: false, funnel }
  }
  const written = await atomicWrite(adapterPath, next, existingAdapter)
  const a7s = !enabling && extraMounts.length ? tagStatus(extraMounts, truncated) : undefined
  return { status: enabling ? 'adapter_ready_for_integration' : 'disabled', written, funnel, a7s }
}

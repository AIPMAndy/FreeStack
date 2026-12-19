export const siteKeyPattern = /^s_[a-z0-9_-]{4,80}$/i

const scriptTag = /<script\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi
const officialScript = /^(?:https:)?\/\/a7s\.ai\/js\/a7s(?:-quality)?(?:-privacy)?\.js(?:[?#].*)?$/i
const mountSignal = /a7s\.ai\/js\/|\bdata-starter-a7s\b|\ba7s(?:-quality)?(?:-privacy)?\.js\b/i
const configSignal = /\b\w*A7S_(?:SITE_KEY|SCRIPT_URL)\b/i
const usageSignal = /\bwindow\.a7s\b|\bdata-a7s-event\b/i
const dynamicMount = /\bwindow\.a7s\s*=\s*[\w$.]+\s*\(|\.dataset\.site\s*=|\.setAttribute\(\s*["']data-site["']/i

function attributes(tag) {
  const attrs = new Map()
  const tokens = /\s+([a-z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)')\s*\}|([^\s<>]+)))?/gi
  for (const [, name, ...values] of tag.matchAll(tokens)) {
    const key = name.toLowerCase()
    const value = values.find(value => value !== undefined)
    attrs.set(key, attrs.has(key) ? undefined : value)
  }
  return attrs
}

function lineAt(text, index) {
  return text.slice(0, index).split('\n').length
}

export function inspectTags(body, file) {
  const text = body.replace(/<!--[\s\S]*?-->|\{\/\*[\s\S]*?\*\/\}/g, comment => comment.replace(/[^\n]/g, ' '))
  const canHaveMarkup = /\.(?:html|jsx|tsx|vue|svelte|astro|php|erb|liquid)$/i.test(file)
  const mounts = []
  const remainder = text.replace(scriptTag, (tag, index) => {
    const attrs = attributes(tag)
    const src = attrs.get('src')
    const key = attrs.get('data-site')
    if (!mountSignal.test(tag) && !configSignal.test(tag) && !siteKeyPattern.test(key ?? '') && !(attrs.has('src') && key?.startsWith('{'))) return tag
    const isStatic = canHaveMarkup && officialScript.test(src ?? '') && siteKeyPattern.test(key ?? '') &&
      !attrs.get('data-cookieless')?.startsWith('{') &&
      !/\{\s*\.\.\.|(?:v-bind:|:)(?:src|data-site)\b/i.test(tag)
    mounts.push({
      file, line: lineAt(text, index), kind: isStatic ? 'static' : 'dynamic',
      key: isStatic ? key : undefined,
      cookieless: isStatic ? attrs.has('data-cookieless') : undefined,
    })
    return tag.replace(/[^\n]/g, ' ')
  })
  const dynamic = remainder.match(mountSignal) ?? (usageSignal.test(remainder) ? remainder.match(dynamicMount) : null)
  if (dynamic) mounts.push({ file, line: lineAt(text, dynamic.index), kind: 'dynamic' })
  const usage = remainder.match(usageSignal)
  return { mounts, usage: usage ? { file, line: lineAt(text, usage.index), kind: 'dynamic' } : null }
}

export function tagStatus(mounts, truncated) {
  const keys = new Set(mounts.map(mount => mount.key).filter(Boolean))
  let status = 'no_a7s_tag'
  let next = 'Preview your product and review the success events and main funnel with the owner.'
  if (keys.size > 1) {
    status = 'conflicting_a7s_configuration'
    next = 'Open the listed locations and verify the authorized domain and its public key in A7s Analytics Install. Keep only that installation in each rendered page, then rerun diagnosis.'
  } else if (mounts.filter(mount => mount.key).length > 1) {
    status = 'duplicate_a7s_tags'
    next = 'Check the listed locations and shared layout. Keep one approved tag per rendered page, preserve its consent and settings, then rerun diagnosis.'
  } else if (truncated || mounts.some(mount => mount.kind === 'dynamic')) {
    status = 'a7s_configuration_unverified'
    next = 'Resolve the environment, proxy or conditional tag and inspect the rendered head with consent both enabled and disabled. Compare its public key with A7s Analytics Install before wiring events or retrying.'
  } else if (mounts.length === 1) {
    status = mounts[0].kind === 'managed' ? 'managed_a7s_adapter' : 'single_static_tag'
    next = 'Compare the installed public key and storage setting with the authorized domain in A7s Analytics Install. Verify one script in the rendered head before reusing it.'
  }
  return { status, locations: mounts.map(({ file, line, kind }) => ({ file, line, kind })), next }
}

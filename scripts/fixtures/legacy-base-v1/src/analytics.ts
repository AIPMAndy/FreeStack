import { eventName, sampleEventName, type Asset, type StudioConfig, type StudioMode } from './catalog'

type Tracker = ((...args:
  | [typeof eventName, { mode: 'demo'; asset: Asset }]
  | [typeof sampleEventName, { mode: 'demo'; feature: StudioMode }]
  | ['studio_render_completed', { real_completion_v1: true }]
  | ['waitlist_signup', { source: string }]
) => void) & { q?: unknown[][] }

declare global {
  interface Window { a7s?: Tracker }
}

let ownedScript: HTMLScriptElement | null = null
let ownedTracker: Tracker | undefined

export function startAnalytics(config: NonNullable<StudioConfig['analytics']>) {
  if (window.a7s || document.querySelector('script[data-starter-a7s], script[src*="//a7s.ai/js/a7s"]')) return
  const queue: Tracker = (...args) => { (queue.q ??= []).push(args) }
  window.a7s ??= queue
  const script = document.createElement('script')
  script.src = 'https://a7s.ai/js/a7s.js'
  script.defer = true
  script.dataset.site = config.siteKey
  script.dataset.starterA7s = ''
  if (config.cookieless) script.dataset.cookieless = ''
  ownedScript = script
  ownedTracker = queue
  script.addEventListener('load', () => { ownedTracker = window.a7s }, { once: true })
  document.head.append(script)
}

function activeTracker() {
  return ownedScript?.isConnected && window.a7s === ownedTracker ? ownedTracker : undefined
}

export function recordDownload(asset: Asset) {
  try { activeTracker()?.(eventName, { mode: 'demo', asset }) }
  catch { /* Export stays available when analytics is blocked. */ }
}

export function recordSample(feature: StudioMode) {
  try { activeTracker()?.(sampleEventName, { mode: 'demo', feature }) }
  catch { /* Preview stays available when analytics is blocked. */ }
}

export function recordRealCompletion(siteKey: string) {
  const tracker = activeTracker()
  if (!tracker || ownedScript?.dataset.site !== siteKey) return false
  try {
    tracker('studio_render_completed', { real_completion_v1: true })
    return true
  } catch { return false }
}

export function recordWaitlistSignup(source: string) {
  try { activeTracker()?.('waitlist_signup', { source }) }
  catch { /* Waitlist stays available when analytics is blocked. */ }
}

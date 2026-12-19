import { useRouterState } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { safeEmbedSetting } from '../../kernel/embed-ids'
import { usePublicSiteConfig } from '../../kernel/public-config-context'
import { officialDemo, testProtection } from '../../studio/site'
import { useViewAsBanner } from './ViewAsBanner'

declare global {
  interface Window {
    $crisp?: unknown[]
    CRISP_WEBSITE_ID?: string
    Tawk_API?: Record<string, unknown> & {
      hideWidget?: () => void
      showWidget?: () => void
      logout?: () => void
      setAttributes?: (attrs: Record<string, string | number | boolean>, cb?: () => void) => void
    }
    Tawk_LoadStart?: Date
  }
}

interface SupportContextResponse {
  readonly signedIn: boolean
  readonly viewingAs?: boolean
  readonly widgetSuppressed?: boolean
  readonly email?: string
  readonly emailHmac?: string
  readonly hmac?: string
  readonly crispHmac?: string
  readonly tawkHmac?: string
  readonly displayName?: string
  readonly emailVerified?: boolean
  readonly planTier?: string
  readonly availableCredits?: number
  readonly accountKind?: string
  readonly user?: {
    readonly userId: string
    readonly displayName: string
    readonly emailVerified: boolean
  }
  readonly segments?: readonly string[]
  readonly attributes?: Readonly<Record<string, string | number | boolean>>
}

function hideSupportWidgetDom() {
  try {
    if (window.$crisp) {
      window.$crisp.push(['do', 'chat:hide'])
    }
  } catch {
    // Ignore third-party SDK errors.
  }
  try {
    window.Tawk_API?.hideWidget?.()
  } catch {
    // Ignore third-party SDK errors.
  }
  for (const selector of ['#crisp-chatbox', '.crisp-client', '.widget-visible']) {
    document.querySelectorAll<HTMLElement>(selector).forEach(el => {
      el.style.display = 'none'
    })
  }
}

function restoreSupportWidgetDom() {
  try {
    if (window.$crisp) {
      window.$crisp.push(['do', 'chat:show'])
    }
  } catch {
    // Ignore third-party SDK errors.
  }
  try {
    window.Tawk_API?.showWidget?.()
  } catch {
    // Ignore third-party SDK errors.
  }
  for (const selector of ['#crisp-chatbox', '.crisp-client', '.widget-visible']) {
    document.querySelectorAll<HTMLElement>(selector).forEach(el => {
      if (el.style.display === 'none') el.style.display = ''
    })
  }
}

/**
 * Lazy-loaded, XSS-hardened Crisp / Tawk.to live support widget with HMAC VIP context sync.
 * - [GATE-P0-1] Hard-suppressed whenever View-As is active or pathname starts with `/admin`.
 * - Never blocks LCP: loads via `requestIdleCallback` (1200ms fallback) or first interaction.
 * - Resets third-party chat sessions on sign-out or user switch via BroadcastChannel.
 */
export function SupportChatWidget() {
  const pathname = useRouterState({ select: state => state.location.pathname })
  const site = usePublicSiteConfig()
  const viewAs = useViewAsBanner()

  const activeUserIdRef = useRef<string | null>(null)
  const appliedFingerprintRef = useRef<string>('')
  const suppressedByServerRef = useRef<boolean>(false)

  const crispId = site.supportChatProvider === 'crisp' ? safeEmbedSetting('crisp', site.crispWebsiteId) : null
  const tawkId = site.supportChatProvider === 'tawk' ? safeEmbedSetting('tawk', site.tawkPropertyId) : null
  const provider = crispId ? 'crisp' : tawkId ? 'tawk' : 'none'

  const disabled =
    officialDemo ||
    testProtection ||
    viewAs.active ||
    pathname.startsWith('/admin') ||
    provider === 'none'

  useEffect(() => {
    if (disabled) {
      hideSupportWidgetDom()
      return
    }

    let cancelled = false
    let injected = false
    let idleId: number | undefined
    let timerId: number | undefined
    let activeAbort: AbortController | null = null

    const applySupportContext = (ctx: SupportContextResponse) => {
      if (cancelled) return
      if (ctx.viewingAs === true || ctx.widgetSuppressed === true) {
        suppressedByServerRef.current = true
        activeUserIdRef.current = null
        appliedFingerprintRef.current = ''
        hideSupportWidgetDom()
        return
      }
      suppressedByServerRef.current = false
      restoreSupportWidgetDom()

      const prevUserId = activeUserIdRef.current
      const nextUserId = ctx.signedIn && ctx.user?.userId ? ctx.user.userId : null

      // Reset chat session on sign-out or user switch to prevent cross-account contamination.
      if (prevUserId && prevUserId !== nextUserId) {
        appliedFingerprintRef.current = ''
        if (provider === 'crisp' && window.$crisp) {
          window.$crisp.push(['do', 'session:reset', [false]])
        } else if (provider === 'tawk' && window.Tawk_API?.logout) {
          window.Tawk_API.logout()
        }
      }
      activeUserIdRef.current = nextUserId

      if (!ctx.signedIn || !ctx.user) return

      const verified = ctx.user.emailVerified === true || ctx.emailVerified === true
      const email = verified && typeof ctx.email === 'string' && ctx.email ? ctx.email : undefined
      const emailHmac = verified ? (ctx.emailHmac ?? ctx.crispHmac ?? ctx.hmac) : undefined
      const tawkHmac = verified ? (ctx.tawkHmac ?? ctx.emailHmac ?? ctx.hmac) : undefined
      const attrs: Record<string, string | number | boolean> = {
        ...(ctx.attributes ?? {}),
        ...(ctx.planTier ? { plan_tier: ctx.planTier } : {}),
        ...(typeof ctx.availableCredits === 'number' ? { available_credits: ctx.availableCredits } : {}),
        ...(ctx.accountKind ? { account_kind: ctx.accountKind } : {}),
      }
      const fingerprint = JSON.stringify({
        userId: ctx.user.userId,
        name: ctx.user.displayName,
        email,
        emailHmac,
        tawkHmac,
        segments: ctx.segments ?? [],
        attrs,
      })
      if (appliedFingerprintRef.current === fingerprint) return
      appliedFingerprintRef.current = fingerprint

      if (provider === 'crisp' && window.$crisp) {
        const displayName = ctx.displayName || ctx.user.displayName
        if (displayName) {
          window.$crisp.push(['set', 'user:nickname', [displayName]])
        }
        if (email) {
          window.$crisp.push(['set', 'user:email', emailHmac ? [email, emailHmac] : [email]])
        }
        if (ctx.segments?.length) {
          window.$crisp.push(['set', 'session:segments', [[...ctx.segments], true]])
        }
        const sessionPairs: Array<[string, string | number | boolean]> = Object.entries(attrs)
        if (emailHmac && !email) {
          sessionPairs.push(['identity_hmac', emailHmac])
        }
        if (sessionPairs.length > 0) {
          window.$crisp.push(['set', 'session:data', [sessionPairs]])
        }
      } else if (provider === 'tawk' && window.Tawk_API?.setAttributes) {
        window.Tawk_API.setAttributes(
          {
            ...(ctx.user.displayName ? { name: ctx.user.displayName } : {}),
            ...(email ? { email } : {}),
            ...(tawkHmac ? { hash: tawkHmac } : {}),
            ...attrs,
          },
          () => {},
        )
      }
    }

    const fetchContextAndApply = async (): Promise<boolean> => {
      activeAbort?.abort()
      const controller = new AbortController()
      activeAbort = controller
      try {
        const res = await fetch('/api/commerce/support-context', {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!res.ok || controller.signal.aborted) return false
        const ctx = (await res.json()) as SupportContextResponse
        if (controller.signal.aborted) return false
        applySupportContext(ctx)
        return !(ctx.viewingAs === true || ctx.widgetSuppressed === true)
      } catch {
        if (!controller.signal.aborted) {
          suppressedByServerRef.current = true
          activeUserIdRef.current = null
          appliedFingerprintRef.current = ''
          hideSupportWidgetDom()
        }
        return false
      }
    }

    const injectScriptIfAllowed = async () => {
      if (injected || cancelled) return
      injected = true
      cleanupTriggers()

      const allowed = await fetchContextAndApply()
      if (!allowed || cancelled) return

      if (provider === 'crisp' && crispId && !document.getElementById('a7s-crisp-script')) {
        window.$crisp = window.$crisp ?? []
        window.CRISP_WEBSITE_ID = crispId
        const script = document.createElement('script')
        script.id = 'a7s-crisp-script'
        script.src = 'https://client.crisp.chat/l.js'
        script.async = true
        script.referrerPolicy = 'strict-origin-when-cross-origin'
        document.head.appendChild(script)
      } else if (provider === 'tawk' && tawkId && !document.getElementById('a7s-tawk-script')) {
        window.Tawk_API = window.Tawk_API ?? {}
        window.Tawk_LoadStart = new Date()
        const prevOnLoad = window.Tawk_API.onLoad
        window.Tawk_API.onLoad = () => {
          if (typeof prevOnLoad === 'function') prevOnLoad()
          appliedFingerprintRef.current = ''
          void fetchContextAndApply()
        }
        const script = document.createElement('script')
        script.id = 'a7s-tawk-script'
        script.src = `https://embed.tawk.to/${tawkId}`
        script.async = true
        script.charset = 'UTF-8'
        script.crossOrigin = 'anonymous'
        script.referrerPolicy = 'strict-origin-when-cross-origin'
        document.head.appendChild(script)
      }
    }

    const trigger = () => {
      void injectScriptIfAllowed()
    }

    const cleanupTriggers = () => {
      window.removeEventListener('pointerdown', trigger)
      window.removeEventListener('keydown', trigger)
      window.removeEventListener('scroll', trigger)
      if (idleId !== undefined && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId)
        idleId = undefined
      }
      if (timerId !== undefined) {
        window.clearTimeout(timerId)
        timerId = undefined
      }
    }

    window.addEventListener('pointerdown', trigger, { passive: true, once: true })
    window.addEventListener('keydown', trigger, { passive: true, once: true })
    window.addEventListener('scroll', trigger, { passive: true, once: true })
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(trigger, { timeout: 2500 })
    } else {
      timerId = window.setTimeout(trigger, 1200)
    }

    // Cross-tab account change listener: reset chat on sign-out/user switch, hot-update on same-user space switch.
    const onAccountChanged = () => {
      if (!injected) return
      void fetchContextAndApply()
    }
    const bus = typeof BroadcastChannel === 'function' ? new BroadcastChannel('starter:account-changed') : null
    if (bus) bus.onmessage = onAccountChanged
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'starter:account-changed') onAccountChanged()
    }
    window.addEventListener('storage', onStorage)

    return () => {
      cancelled = true
      activeAbort?.abort()
      cleanupTriggers()
      bus?.close()
      window.removeEventListener('storage', onStorage)
    }
  }, [disabled, provider, crispId, tawkId])

  if (disabled) return null
  return null
}

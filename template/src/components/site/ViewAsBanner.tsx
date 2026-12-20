import { useQueryClient } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { Eye, LogOut, ShieldAlert } from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { cn } from '../../lib/cn'
import { officialDemo, testProtection } from '../../studio/site'

export interface ViewAsBannerState {
  readonly active: boolean
  readonly sessionId?: string
  readonly targetUserId?: string
  readonly targetDisplayName?: string
  readonly targetAccountId?: string
  readonly expiresAt?: number
}

const INACTIVE_VIEW_AS: ViewAsBannerState = { active: false }
const BANNER_HEIGHT_VAR = '--top-banner-h'
const BANNER_HEIGHT_VALUE = '2.5rem'

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function readSsrViewAsPayload(): ViewAsBannerState {
  if (typeof document === 'undefined') return INACTIVE_VIEW_AS
  try {
    const winPayload = (window as { __freestack_view_as__?: unknown }).__freestack_view_as__
    if (winPayload && typeof winPayload === 'object' && (winPayload as { active?: unknown }).active === true) {
      return winPayload as ViewAsBannerState
    }
    const el = document.getElementById('__freestack_view_as__')
    if (!el?.textContent) return INACTIVE_VIEW_AS
    const parsed = JSON.parse(el.textContent) as Partial<ViewAsBannerState>
    if (parsed?.active === true && typeof parsed.expiresAt === 'number') {
      return {
        active: true,
        sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined,
        targetUserId: typeof parsed.targetUserId === 'string' ? parsed.targetUserId : undefined,
        targetDisplayName: typeof parsed.targetDisplayName === 'string' ? parsed.targetDisplayName : undefined,
        targetAccountId: typeof parsed.targetAccountId === 'string' ? parsed.targetAccountId : undefined,
        expiresAt: parsed.expiresAt,
      }
    }
  } catch {
    // Malformed SSR payload safely collapses to inactive.
  }
  return INACTIVE_VIEW_AS
}

function formatRemaining(secondsLeft: number): string {
  const safe = Math.max(0, Math.floor(secondsLeft))
  const mm = String(Math.floor(safe / 60)).padStart(2, '0')
  const ss = String(safe % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

function isZhDocument(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.lang?.toLowerCase().startsWith('zh') ?? false
}

const ViewAsBannerContext = createContext<ViewAsBannerState>(INACTIVE_VIEW_AS)

export function useViewAsBanner(): ViewAsBannerState {
  return useContext(ViewAsBannerContext)
}

export function ViewAsBannerProvider({ children }: { readonly children: ReactNode }) {
  const pathname = useRouterState({ select: state => state.location.pathname })
  const [banner, setBanner] = useState<ViewAsBannerState>(INACTIVE_VIEW_AS)
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000))
  const [exiting, setExiting] = useState(false)
  const autoExitFiredRef = useRef(false)
  const bannerActiveRef = useRef(false)
  bannerActiveRef.current = banner.active
  const queryClient = useQueryClient()

  // Read SSR-injected <script id="__freestack_view_as__"> synchronously before first paint (0 FOUC, 0 hydration mismatch).
  useIsoLayoutEffect(() => {
    if (officialDemo || testProtection) return
    const initial = readSsrViewAsPayload()
    if (initial.active) {
      setBanner(initial)
      setNowSec(Math.floor(Date.now() / 1000))
      document.documentElement.style.setProperty(BANNER_HEIGHT_VAR, BANNER_HEIGHT_VALUE)
    }
  }, [])

  // Keep --top-banner-h strictly synchronized with active banner state.
  useIsoLayoutEffect(() => {
    if (banner.active) {
      document.documentElement.style.setProperty(BANNER_HEIGHT_VAR, BANNER_HEIGHT_VALUE)
    } else {
      document.documentElement.style.removeProperty(BANNER_HEIGHT_VAR)
    }
    return () => {
      document.documentElement.style.removeProperty(BANNER_HEIGHT_VAR)
    }
  }, [banner.active])

  // Sync live status from server on mount/navigation for account/admin routes or when SSR reported active.
  useEffect(() => {
    if (officialDemo || testProtection) return
    const shouldCheck =
      bannerActiveRef.current ||
      readSsrViewAsPayload().active ||
      pathname.startsWith('/account') ||
      pathname.startsWith('/admin')
    if (!shouldCheck) return
    const controller = new AbortController()
    void fetch('/api/admin/view-as/status', {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(res => (res.ok ? (res.json() as Promise<Partial<ViewAsBannerState> & { viewAs?: ViewAsBannerState }>) : null))
      .then(data => {
        if (controller.signal.aborted || !data) return
        const resolved = data.viewAs ?? data
        if (resolved?.active === true && typeof resolved.expiresAt === 'number') {
          setBanner({
            active: true,
            sessionId: typeof resolved.sessionId === 'string' ? resolved.sessionId : undefined,
            targetUserId: typeof resolved.targetUserId === 'string' ? resolved.targetUserId : undefined,
            targetDisplayName: typeof resolved.targetDisplayName === 'string' ? resolved.targetDisplayName : undefined,
            targetAccountId: typeof resolved.targetAccountId === 'string' ? resolved.targetAccountId : undefined,
            expiresAt: resolved.expiresAt,
          })
          setNowSec(Math.floor(Date.now() / 1000))
        } else {
          setBanner(INACTIVE_VIEW_AS)
        }
      })
      .catch(() => {
        // Keep current SSR state if transient status poll fails.
      })
    return () => controller.abort()
  }, [pathname])

  const handleExit = useCallback(async () => {
    if (exiting) return
    setExiting(true)
    const targetUserId = banner.targetUserId
    try {
      await fetch('/api/admin/view-as/exit', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    } catch {
      // Proceed to clear cache and return to admin regardless of network error.
    } finally {
      document.documentElement.style.removeProperty(BANNER_HEIGHT_VAR)
      await queryClient.cancelQueries()
      queryClient.removeQueries()
      const dest = targetUserId ? `/admin/users/${encodeURIComponent(targetUserId)}` : '/admin'
      window.location.assign(dest)
    }
  }, [banner.targetUserId, exiting, queryClient])

  // 1-second live countdown with automatic clean exit when timer hits 00:00.
  useEffect(() => {
    if (!banner.active || typeof banner.expiresAt !== 'number') return
    autoExitFiredRef.current = false
    const tick = () => {
      const current = Math.floor(Date.now() / 1000)
      setNowSec(current)
      if (banner.expiresAt! - current <= 0 && !autoExitFiredRef.current) {
        autoExitFiredRef.current = true
        void handleExit()
      }
    }
    tick()
    const interval = window.setInterval(tick, 1000)
    return () => window.clearInterval(interval)
  }, [banner.active, banner.expiresAt, handleExit])

  const zh = isZhDocument()
  const remainingSec = banner.active && typeof banner.expiresAt === 'number' ? Math.max(0, banner.expiresAt - nowSec) : 0
  const urgent = remainingSec <= 120
  const displayTarget = banner.targetDisplayName?.trim() || banner.targetUserId || ''

  return (
    <ViewAsBannerContext.Provider value={banner}>
      {banner.active ? (
        <section
          aria-live="polite"
          aria-label={zh ? '只读排障视角通知条' : 'Read-only View-As banner'}
          data-slot="view-as-banner"
          className={cn(
            'sticky top-0 z-50 flex min-h-10 w-full flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-xs backdrop-blur-md sm:px-5',
            'border-[oklch(0.82_0.095_78)] bg-[oklch(0.965_0.032_82)] text-[oklch(0.35_0.088_68)]',
            'dark:border-[oklch(0.42_0.095_75)] dark:bg-[oklch(0.235_0.038_74)] dark:text-[oklch(0.88_0.075_82)]',
            urgent && 'border-b-2',
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            {urgent ? (
              <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Eye className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="font-semibold">
              {zh ? '只读排障视角：' : 'Read-Only View-As: '}
              <span className="font-mono font-semibold">{displayTarget}</span>
            </span>
            <span aria-hidden="true" className="opacity-60">·</span>
            <span
              className={cn(
                'rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                'bg-[oklch(0.82_0.095_78)]/30 dark:bg-[oklch(0.42_0.095_75)]/40',
              )}
            >
              {zh ? `剩余 ${formatRemaining(remainingSec)}` : `${formatRemaining(remainingSec)} remaining`}
            </span>
            <span aria-hidden="true" className="hidden opacity-60 sm:inline">·</span>
            <span className="hidden opacity-90 sm:inline">
              {zh ? '变更操作已锁定' : 'Mutations disabled'}
            </span>
          </div>

          <button
            type="button"
            disabled={exiting}
            onClick={() => void handleExit()}
            className={cn(
              'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-button)] border px-2.5 text-[11px] font-semibold transition-opacity hover:opacity-85 disabled:opacity-50',
              'border-[oklch(0.65_0.11_72)] bg-[oklch(0.35_0.088_68)] text-[oklch(0.985_0.01_82)]',
              'dark:border-[oklch(0.75_0.09_82)] dark:bg-[oklch(0.88_0.075_82)] dark:text-[oklch(0.22_0.038_74)]',
            )}
          >
            <LogOut className="size-3" aria-hidden="true" />
            <span>{zh ? '退出排障' : 'Exit View-As'}</span>
          </button>
        </section>
      ) : null}
      {children}
    </ViewAsBannerContext.Provider>
  )
}

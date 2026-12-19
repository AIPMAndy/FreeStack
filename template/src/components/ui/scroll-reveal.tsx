import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { cn } from '../../lib/cn'

type ObserverCallback = () => void
let sharedObserver: IntersectionObserver | null = null
const targets = new WeakMap<Element, ObserverCallback>()

function observeOnce(el: Element, onEnter: ObserverCallback): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onEnter()
    return () => {}
  }
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting || entry.intersectionRatio > 0) {
            const cb = targets.get(entry.target)
            targets.delete(entry.target)
            sharedObserver?.unobserve(entry.target)
            cb?.()
          }
        }
      },
      { threshold: 0.08, rootMargin: '0px 0px -40px 0px' },
    )
  }
  targets.set(el, onEnter)
  sharedObserver.observe(el)
  return () => {
    targets.delete(el)
    sharedObserver?.unobserve(el)
  }
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

export interface ScrollRevealProps extends ComponentProps<'div'> {
  /** Stagger index within a sibling grid/row (55ms per step, capped at 220ms). */
  readonly staggerIndex?: number
}

/**
 * Below-the-fold accessible progressive reveal wrapper.
 * - SSR initial state is ALWAYS `'visible'` (100% readable without JS, zero LCP penalty).
 * - Never wrap Hero or SiteHeader.
 * - Four escape hatches: prefers-reduced-motion, onFocusCapture, hashchange, and @media print.
 */
export function ScrollReveal({ staggerIndex = 0, className, style, children, ...props }: ScrollRevealProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [state, setState] = useState<'visible' | 'pending' | 'revealed'>('visible')

  useIsoLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof window === 'undefined') return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return

    const rect = el.getBoundingClientRect()
    // Elements already inside or above the initial viewport never flash hidden-then-revealed.
    if (rect.top < window.innerHeight * 0.92) return

    setState('pending')
    const cleanupObserver = observeOnce(el, () => setState('revealed'))

    const onHashJump = () => {
      const rawHash = window.location.hash
      if (!rawHash || rawHash.length < 2) return
      let targetId = ''
      try {
        targetId = decodeURIComponent(rawHash.slice(1))
      } catch {
        return
      }
      if (!targetId) return
      const hit = document.getElementById(targetId)
      if (hit && (hit === el || el.contains(hit))) {
        cleanupObserver()
        setState('visible')
      }
    }
    window.addEventListener('hashchange', onHashJump)
    return () => {
      cleanupObserver()
      window.removeEventListener('hashchange', onHashJump)
    }
  }, [])

  const delayMs = state === 'revealed' ? Math.min(Math.max(0, staggerIndex) * 55, 220) : 0

  return (
    <div
      ref={ref}
      data-slot="scroll-reveal"
      data-reveal={state}
      onFocusCapture={() => {
        if (state === 'pending') setState('visible')
      }}
      style={{
        ...style,
        transitionDelay: delayMs > 0 ? `${delayMs}ms` : undefined,
      }}
      className={cn(
        'print:opacity-100 print:transform-none',
        state === 'pending' && 'translate-y-3.5 opacity-[0.01]',
        state === 'revealed' &&
          'translate-y-0 opacity-100 transition-[opacity,transform] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )
}

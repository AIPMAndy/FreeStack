import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from 'react'

export type UiLocale = 'en' | 'zh'

const UiLocaleContext = createContext<UiLocale | null>(null)

function detectDomLocale(): UiLocale {
  if (typeof document === 'undefined') return 'en'
  const raw = document.documentElement.lang?.trim().toLowerCase() ?? ''
  return raw.startsWith('zh') ? 'zh' : 'en'
}

export function UiLocaleProvider({
  locale,
  children,
}: {
  readonly locale: UiLocale
  readonly children?: ReactNode
}) {
  return createElement(UiLocaleContext.Provider, { value: locale }, children)
}

/**
 * Domain-agnostic UI primitive locale hook.
 * Reads from an enclosing `<UiLocaleProvider>` when present, or falls back to
 * observing `<html lang>` so shared UI primitives never depend on admin modules.
 */
export function useUiLocale(): UiLocale {
  const fromContext = useContext(UiLocaleContext)
  const [domLocale, setDomLocale] = useState<UiLocale>(() => fromContext ?? detectDomLocale())

  useEffect(() => {
    if (fromContext !== null || typeof document === 'undefined') return
    const sync = () => setDomLocale(detectDomLocale())
    sync()
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => observer.disconnect()
  }, [fromContext])

  return fromContext ?? domLocale
}

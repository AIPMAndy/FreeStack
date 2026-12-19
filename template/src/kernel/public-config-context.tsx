import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { safeEmbedSetting } from './embed-ids.ts'
import {
  DEFAULT_PUBLIC_SITE_CONFIG,
  readHydratedPublicSiteConfig,
  type PublicSiteConfig,
} from './public-config.ts'

const PublicSiteConfigContext = createContext<PublicSiteConfig>(DEFAULT_PUBLIC_SITE_CONFIG)

export function PublicSiteConfigProvider({
  fallback,
  children,
}: {
  readonly fallback?: Partial<PublicSiteConfig>
  readonly children: ReactNode
}) {
  const [config, setConfig] = useState<PublicSiteConfig>(() =>
    readHydratedPublicSiteConfig({ ...DEFAULT_PUBLIC_SITE_CONFIG, ...fallback }),
  )
  const fallbackRef = useRef(fallback)
  fallbackRef.current = fallback

  useEffect(() => {
    const hydrated = readHydratedPublicSiteConfig({
      ...DEFAULT_PUBLIC_SITE_CONFIG,
      ...fallbackRef.current,
    })
    setConfig(hydrated)
    // Listen for live config updates when admin saves settings in another tab.
    let active = true
    const refresh = () => {
      void fetch('/api/config', { credentials: 'same-origin' })
        .then(res => (res.ok ? res.json() : null))
        .then(data => {
          if (!active || !data || typeof data !== 'object') return
          const site = (data as { site?: Partial<PublicSiteConfig> }).site
          if (site && typeof site === 'object') {
            setConfig(prev => ({
              ...prev,
              ...site,
              crispWebsiteId: safeEmbedSetting('crisp', site.crispWebsiteId),
              tawkPropertyId: safeEmbedSetting('tawk', site.tawkPropertyId),
            }))
          }
        })
        .catch(() => {})
    }
    window.addEventListener('a7s:public-config-refresh', refresh)
    return () => {
      active = false
      window.removeEventListener('a7s:public-config-refresh', refresh)
    }
  }, [])

  return (
    <PublicSiteConfigContext.Provider value={config}>
      {children}
    </PublicSiteConfigContext.Provider>
  )
}

export function usePublicSiteConfig(): PublicSiteConfig {
  return useContext(PublicSiteConfigContext)
}

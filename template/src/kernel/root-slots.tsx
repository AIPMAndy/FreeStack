import type { ReactNode } from 'react'
import { collectClientKeyedRootSlots } from './client-module-registry'

export function ModuleRootSlots({ slot }: { slot: 'nav' | 'footer' }) {
  const slots = collectClientKeyedRootSlots()
  const entries = slot === 'nav' ? slots.nav : slots.footer
  if (entries.length === 0) return null
  return (
    <>
      {entries.map(({ key, Component }) => (
        <Component key={key} />
      ))}
    </>
  )
}

export function ModuleRootProviders({ children }: { children: ReactNode }) {
  const { providers } = collectClientKeyedRootSlots()
  if (providers.length === 0) return <>{children}</>
  let node: ReactNode = children
  for (let index = providers.length - 1; index >= 0; index -= 1) {
    const { key, Component: Provider } = providers[index]!
    node = <Provider key={key}>{node}</Provider>
  }
  return <>{node}</>
}

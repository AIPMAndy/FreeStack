import type { ComponentType, ReactNode } from 'react'
import type { AdminNavItem, AdminPluginManifest, AdminUserDetailSection } from './contracts.ts'
import type { KeyedRootSlot } from './module-registry.ts'

export interface ClientModuleManifest {
  id: string
  order?: number
  rootSlots?: {
    nav?: readonly ComponentType[]
    footer?: readonly ComponentType[]
    providers?: readonly ComponentType<{ children: ReactNode }>[]
  }
  admin?: Pick<AdminPluginManifest, 'navItems' | 'userDetailSections'>
}

interface ClientManifestExports {
  default?: ClientModuleManifest
  manifest?: ClientModuleManifest
}

function sortByOrder<T extends { order?: number } & { id?: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const ao = a.order ?? 100
    const bo = b.order ?? 100
    return ao !== bo ? ao - bo : String(a.id ?? '').localeCompare(String(b.id ?? ''))
  })
}

const manualClientManifests = new Map<string, ClientModuleManifest>()
let discoveredCache: ClientModuleManifest[] | null = null

function getClientManifests(): ClientModuleManifest[] {
  if (discoveredCache === null) {
    const discovered: ClientModuleManifest[] = []
    let entries: Record<string, ClientManifestExports> = {}
    try {
      entries = import.meta.glob('../modules/*/manifest.client.{ts,tsx}', { eager: true }) as Record<
        string,
        ClientManifestExports
      >
    } catch {
      entries = {}
    }
    for (const exportsObj of Object.values(entries)) {
      const candidate = exportsObj?.default ?? exportsObj?.manifest
      if (candidate && typeof candidate.id === 'string') discovered.push(candidate)
    }
    discoveredCache = discovered
  }
  const merged = new Map<string, ClientModuleManifest>()
  for (const item of discoveredCache) merged.set(item.id, item)
  for (const [id, item] of manualClientManifests) merged.set(id, item)
  return sortByOrder([...merged.values()])
}

export function registerClientModuleManifest(manifest: ClientModuleManifest): void {
  if (!manifest.id) throw new Error('ClientModuleManifest requires a non-empty id.')
  manualClientManifests.set(manifest.id, manifest)
}

export function resetClientModuleManifestsForTest(): void {
  manualClientManifests.clear()
  discoveredCache = null
}

export function collectClientAdminNavItems(): AdminNavItem[] {
  return getClientManifests()
    .flatMap(mod => mod.admin?.navItems ?? [])
    .sort((a, b) => ((a.order ?? 100) !== (b.order ?? 100) ? (a.order ?? 100) - (b.order ?? 100) : a.id.localeCompare(b.id)))
}

export function collectClientAdminUserDetailSections(): AdminUserDetailSection[] {
  return getClientManifests()
    .flatMap(mod => mod.admin?.userDetailSections ?? [])
    .sort((a, b) => ((a.order ?? 100) !== (b.order ?? 100) ? (a.order ?? 100) - (b.order ?? 100) : a.id.localeCompare(b.id)))
}

export function collectClientKeyedRootSlots(): {
  nav: KeyedRootSlot<ComponentType>[]
  footer: KeyedRootSlot<ComponentType>[]
  providers: KeyedRootSlot<ComponentType<{ children: ReactNode }>>[]
} {
  const manifests = getClientManifests()
  return {
    nav: manifests.flatMap(mod =>
      (mod.rootSlots?.nav ?? []).map((Component, idx) => ({ key: `${mod.id}:nav:${idx}`, Component })),
    ),
    footer: manifests.flatMap(mod =>
      (mod.rootSlots?.footer ?? []).map((Component, idx) => ({ key: `${mod.id}:footer:${idx}`, Component })),
    ),
    providers: manifests.flatMap(mod =>
      (mod.rootSlots?.providers ?? []).map((Component, idx) => ({ key: `${mod.id}:providers:${idx}`, Component })),
    ),
  }
}

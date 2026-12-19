import type { ComponentType, ReactNode } from 'react'
import type { ErasedAdminOperationSpec } from '../admin/control-plane/contracts.ts'
import type { AuthLifecycleHooks } from './auth-hooks.ts'
import type {
  AccountNavItem,
  AdminNavItem,
  AdminTimelineProvider,
  AdminUserDetailSection,
  ModuleMigrationSpec,
  SettingGroupSchema,
  SettingTestSpec,
  StarterModule,
} from './contracts.ts'

const manualRegistry = new Map<string, StarterModule>()

function sortModules(list: StarterModule[]): StarterModule[] {
  return [...list].sort((a, b) => (a.order !== b.order ? a.order - b.order : a.id.localeCompare(b.id)))
}

export function registerStarterModule(mod: StarterModule): void {
  if (!mod.id || typeof mod.order !== 'number') {
    throw new Error('StarterModule requires a non-empty string id and numeric order.')
  }
  manualRegistry.set(mod.id, mod)
}

export function resetStarterModulesForTest(): void {
  manualRegistry.clear()
}

export function getStarterModules(): readonly StarterModule[] {
  return sortModules([...manualRegistry.values()])
}

export function collectAdminNavItems(modules: readonly StarterModule[] = getStarterModules()): AdminNavItem[] {
  return modules
    .flatMap(mod => mod.admin?.navItems ?? [])
    .sort((a, b) => ((a.order ?? 100) !== (b.order ?? 100) ? (a.order ?? 100) - (b.order ?? 100) : a.id.localeCompare(b.id)))
}

export function collectAdminTimelineProviders(
  modules: readonly StarterModule[] = getStarterModules(),
): AdminTimelineProvider[] {
  return modules
    .flatMap(mod => mod.admin?.timelineProviders ?? [])
    .sort((a, b) => ((a.kindRank ?? 50) !== (b.kindRank ?? 50) ? (a.kindRank ?? 50) - (b.kindRank ?? 50) : a.id.localeCompare(b.id)))
}

export function collectAdminOperations(
  modules: readonly StarterModule[] = getStarterModules(),
): ErasedAdminOperationSpec[] {
  return modules.flatMap(mod => mod.admin?.operations ?? [])
}

export function collectAdminTestSpecs(
  modules: readonly StarterModule[] = getStarterModules(),
): SettingTestSpec[] {
  return modules.flatMap(mod => mod.admin?.testSpecs ?? [])
}

export function collectAdminUserDetailSections(
  modules: readonly StarterModule[] = getStarterModules(),
): AdminUserDetailSection[] {
  return modules
    .flatMap(mod => mod.admin?.userDetailSections ?? [])
    .sort((a, b) => ((a.order ?? 100) !== (b.order ?? 100) ? (a.order ?? 100) - (b.order ?? 100) : a.id.localeCompare(b.id)))
}

export function collectAuthLifecycleHooks(
  modules: readonly StarterModule[] = getStarterModules(),
): AuthLifecycleHooks[] {
  return modules.map(mod => mod.authHooks).filter((hook): hook is AuthLifecycleHooks => Boolean(hook))
}

export function collectAccountNavItems(modules: readonly StarterModule[] = getStarterModules()): AccountNavItem[] {
  return modules
    .flatMap(mod => mod.account?.navItems ?? [])
    .sort((a, b) => ((a.order ?? 100) !== (b.order ?? 100) ? (a.order ?? 100) - (b.order ?? 100) : a.id.localeCompare(b.id)))
}

export function collectSettingGroups(modules: readonly StarterModule[] = getStarterModules()): SettingGroupSchema[] {
  return modules
    .flatMap(mod => [...(mod.settings ?? []), ...(mod.admin?.settingsGroups ?? [])])
    .sort((a, b) => ((a.order ?? 100) !== (b.order ?? 100) ? (a.order ?? 100) - (b.order ?? 100) : a.id.localeCompare(b.id)))
}

export function collectMigrations(modules: readonly StarterModule[] = getStarterModules()): ModuleMigrationSpec[] {
  return modules.flatMap(mod => mod.migrations ?? [])
}

export interface KeyedRootSlot<T> {
  key: string
  Component: T
}

export function collectKeyedRootSlots(modules: readonly StarterModule[] = getStarterModules()): {
  nav: KeyedRootSlot<ComponentType>[]
  footer: KeyedRootSlot<ComponentType>[]
  providers: KeyedRootSlot<ComponentType<{ children: ReactNode }>>[]
} {
  return {
    nav: modules.flatMap(mod =>
      (mod.rootSlots?.nav ?? []).map((Component, idx) => ({ key: `${mod.id}:nav:${idx}`, Component })),
    ),
    footer: modules.flatMap(mod =>
      (mod.rootSlots?.footer ?? []).map((Component, idx) => ({ key: `${mod.id}:footer:${idx}`, Component })),
    ),
    providers: modules.flatMap(mod =>
      (mod.rootSlots?.providers ?? []).map((Component, idx) => ({ key: `${mod.id}:providers:${idx}`, Component })),
    ),
  }
}

export function collectRootSlots(modules: readonly StarterModule[] = getStarterModules()): {
  nav: ComponentType[]
  footer: ComponentType[]
  providers: ComponentType<{ children: ReactNode }>[]
} {
  const keyed = collectKeyedRootSlots(modules)
  return {
    nav: keyed.nav.map(entry => entry.Component),
    footer: keyed.footer.map(entry => entry.Component),
    providers: keyed.providers.map(entry => entry.Component),
  }
}

import type { StarterModule } from './contracts.ts'
import { registerStarterModule } from './module-registry.ts'

interface ServerModuleExports {
  default?: StarterModule
  module?: StarterModule
}

let loaded = false

export function loadServerStarterModules(): void {
  if (loaded) return
  loaded = true
  let entries: Record<string, ServerModuleExports> = {}
  try {
    entries = import.meta.glob('../modules/*/module.{ts,tsx}', { eager: true }) as Record<string, ServerModuleExports>
  } catch {
    return
  }
  for (const exportsObj of Object.values(entries)) {
    const candidate = exportsObj?.default ?? exportsObj?.module
    if (candidate && typeof candidate.id === 'string' && typeof candidate.order === 'number') {
      registerStarterModule(candidate)
    }
  }
}

loadServerStarterModules()

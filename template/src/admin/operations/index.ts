import { collectAdminOperations } from '../../kernel/module-registry.ts'
import type { ErasedAdminOperationSpec } from '../control-plane/contracts.ts'
import { AdminOperationRegistry } from '../control-plane/registry.ts'
import { baseAdminOperations } from './base-operations.ts'

const extraDynamicOperations: ErasedAdminOperationSpec[] = []

/**
 * Allows downstream plugins (e.g. Admin MCP Agent keys/approvals, Redeem Codes) to register
 * additional AdminOperationSpec instances into the shared single-source control plane.
 */
export function registerExtraAdminOperations(specs: readonly ErasedAdminOperationSpec[]): void {
  for (const spec of specs) {
    if (!extraDynamicOperations.some(existing => existing.id === spec.id)) {
      extraDynamicOperations.push(spec)
    }
  }
}

export function createAdminOperationRegistry(
  moduleSpecs: readonly ErasedAdminOperationSpec[] = [],
): AdminOperationRegistry {
  const registry = new AdminOperationRegistry()
  registry.registerMany(baseAdminOperations)
  registry.registerMany(moduleSpecs)
  registry.registerMany(collectAdminOperations())
  registry.registerMany(extraDynamicOperations)
  return registry
}

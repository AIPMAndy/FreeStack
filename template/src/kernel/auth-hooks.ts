import type { D1DatabaseLike } from './runtime-config.ts'
import { collectAuthLifecycleHooks, getStarterModules } from './module-registry.ts'

export interface AuthUserCreatedEvent {
  readonly db: D1DatabaseLike
  readonly env: Record<string, unknown>
  readonly userId: string
  readonly accountId?: string
  readonly request?: Request
  readonly provider: 'magic_link' | 'password' | 'google' | 'google_one_tap' | 'oidc'
  readonly locale?: string
  readonly nowEpoch: number
}

export interface AuthSessionIssuedEvent {
  readonly db: D1DatabaseLike
  readonly env: Record<string, unknown>
  readonly userId: string
  readonly request?: Request
  readonly nowEpoch: number
}

export interface AuthEmailVerifiedEvent {
  readonly db: D1DatabaseLike
  readonly env: Record<string, unknown>
  readonly userId: string
  readonly nowEpoch: number
}

export interface AuthAccountDeletedEvent {
  readonly db: D1DatabaseLike
  readonly env: Record<string, unknown>
  readonly userId: string
  readonly personalAccountId: string
  readonly nowEpoch: number
}

/**
 * DIP Auth Lifecycle Hook Port.
 * Feature modules register attribution capture, non-privileged initial role binding,
 * and post-deletion cleanup without core auth modules importing business modules.
 *
 * Security invariant: Auth hooks MUST NEVER auto-elevate the first registered user
 * to super_admin / owner. Root owner access remains controlled by A7S_OWNER_EMAIL / Access.
 */
export interface AuthLifecycleHooks {
  readonly id?: string
  onUserCreated?(event: AuthUserCreatedEvent): Promise<void> | void
  onSessionIssued?(event: AuthSessionIssuedEvent): Promise<void> | void
  onEmailVerified?(event: AuthEmailVerifiedEvent): Promise<void> | void
  onAccountDeleted?(event: AuthAccountDeletedEvent): Promise<void> | void
}

const registeredHooks: AuthLifecycleHooks[] = []

export function registerAuthLifecycleHooks(hooks: AuthLifecycleHooks): () => void {
  if (hooks.id) {
    const existingIdx = registeredHooks.findIndex(item => item.id === hooks.id)
    if (existingIdx >= 0) {
      registeredHooks[existingIdx] = hooks
      return () => {
        const idx = registeredHooks.indexOf(hooks)
        if (idx >= 0) registeredHooks.splice(idx, 1)
      }
    }
  }
  registeredHooks.push(hooks)
  return () => {
    const idx = registeredHooks.indexOf(hooks)
    if (idx >= 0) registeredHooks.splice(idx, 1)
  }
}

export function clearAuthLifecycleHooksForTest(): void {
  registeredHooks.length = 0
}

export function getAuthLifecycleHooks(): readonly AuthLifecycleHooks[] {
  const merged = [...registeredHooks]
  for (const hook of collectAuthLifecycleHooks(getStarterModules())) {
    if (merged.some(item => item === hook || (hook.id && item.id === hook.id))) continue
    merged.push(hook)
  }
  return merged
}

export async function emitAuthUserCreated(event: AuthUserCreatedEvent): Promise<void> {
  for (const hook of getAuthLifecycleHooks()) {
    if (!hook.onUserCreated) continue
    try {
      await hook.onUserCreated(event)
    } catch {
      // Non-critical lifecycle hooks must never break authentication flows.
    }
  }
}

export async function emitAuthSessionIssued(event: AuthSessionIssuedEvent): Promise<void> {
  for (const hook of getAuthLifecycleHooks()) {
    if (!hook.onSessionIssued) continue
    try {
      await hook.onSessionIssued(event)
    } catch {
      // Isolate hook errors from session issuance.
    }
  }
}

export async function emitAuthEmailVerified(event: AuthEmailVerifiedEvent): Promise<void> {
  for (const hook of getAuthLifecycleHooks()) {
    if (!hook.onEmailVerified) continue
    try {
      await hook.onEmailVerified(event)
    } catch {
      // Isolate hook errors from verification flows.
    }
  }
}

export async function emitAuthAccountDeleted(event: AuthAccountDeletedEvent): Promise<void> {
  for (const hook of getAuthLifecycleHooks()) {
    if (!hook.onAccountDeleted) continue
    try {
      await hook.onAccountDeleted(event)
    } catch {
      // Isolate hook errors from self-deletion completion.
    }
  }
}

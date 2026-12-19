import type { Database } from './db.ts'

export interface AuthLifecycleBridge {
  emitAuthUserCreated(event: {
    readonly db: unknown
    readonly env: Record<string, unknown>
    readonly userId: string
    readonly accountId?: string
    readonly request?: Request
    readonly provider: 'magic_link' | 'password' | 'google' | 'google_one_tap' | 'oidc'
    readonly locale?: string
    readonly nowEpoch: number
  }): Promise<void>
  emitAuthSessionIssued(event: {
    readonly db: unknown
    readonly env: Record<string, unknown>
    readonly userId: string
    readonly request?: Request
    readonly nowEpoch: number
  }): Promise<void>
  emitAuthEmailVerified(event: {
    readonly db: unknown
    readonly env: Record<string, unknown>
    readonly userId: string
    readonly nowEpoch: number
  }): Promise<void>
  emitAuthAccountDeleted(event: {
    readonly db: unknown
    readonly env: Record<string, unknown>
    readonly userId: string
    readonly personalAccountId: string
    readonly nowEpoch: number
  }): Promise<void>
}

let boundBridge: AuthLifecycleBridge | null = null
let lazyPromise: Promise<AuthLifecycleBridge | null> | null = null

/**
 * Registers the kernel AuthLifecycleHooks emitter synchronously (DIP).
 * Called during Worker bootstrap so bundled runtimes never need dynamic imports.
 */
export function bindKernelAuthHooks(bridge: AuthLifecycleBridge): void {
  boundBridge = bridge
}

async function resolveBridge(): Promise<AuthLifecycleBridge | null> {
  if (boundBridge) return boundBridge
  if (!lazyPromise) {
    const target = '../kernel/auth-hooks.ts'
    lazyPromise = import(/* @vite-ignore */ target)
      .then(mod => {
        if (
          mod &&
          typeof mod.emitAuthUserCreated === 'function' &&
          typeof mod.emitAuthSessionIssued === 'function' &&
          typeof mod.emitAuthEmailVerified === 'function' &&
          typeof mod.emitAuthAccountDeleted === 'function'
        ) {
          boundBridge = mod as AuthLifecycleBridge
          return boundBridge
        }
        return null
      })
      .catch(() => null)
  }
  return lazyPromise
}

export async function dispatchAuthUserCreated(event: {
  readonly db: Database
  readonly env: Record<string, unknown>
  readonly userId: string
  readonly accountId?: string
  readonly request?: Request
  readonly provider: 'magic_link' | 'password' | 'google' | 'google_one_tap' | 'oidc'
  readonly locale?: string
  readonly nowEpoch: number
}): Promise<void> {
  const bridge = await resolveBridge()
  if (bridge) await bridge.emitAuthUserCreated(event)
}

export async function dispatchAuthSessionIssued(event: {
  readonly db: Database
  readonly env: Record<string, unknown>
  readonly userId: string
  readonly request?: Request
  readonly nowEpoch: number
}): Promise<void> {
  const bridge = await resolveBridge()
  if (bridge) await bridge.emitAuthSessionIssued(event)
}

export async function dispatchAuthEmailVerified(event: {
  readonly db: Database
  readonly env: Record<string, unknown>
  readonly userId: string
  readonly nowEpoch: number
}): Promise<void> {
  const bridge = await resolveBridge()
  if (bridge) await bridge.emitAuthEmailVerified(event)
}

export async function dispatchAuthAccountDeleted(event: {
  readonly db: Database
  readonly env: Record<string, unknown>
  readonly userId: string
  readonly personalAccountId: string
  readonly nowEpoch: number
}): Promise<void> {
  const bridge = await resolveBridge()
  if (bridge) await bridge.emitAuthAccountDeleted(event)
}

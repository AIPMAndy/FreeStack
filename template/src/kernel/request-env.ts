import { AsyncLocalStorage } from 'node:async_hooks'
import type { PublicSiteConfig } from './public-config.ts'
import type { ViewAsPublicBanner } from './view-as-guard.ts'
import type { AdminBootLocale } from '../admin/ui/boot-locale.ts'

export interface WorkerRequestContext {
  readonly request: Request
  readonly env: Record<string, unknown>
  readonly publicSiteConfig?: PublicSiteConfig
  readonly adminLocale?: AdminBootLocale
  readonly viewAs?: ViewAsPublicBanner | null
}

const storage = new AsyncLocalStorage<WorkerRequestContext>()

/**
 * Runs a server request handler inside an isolated per-request context so
 * TanStack Start `createServerFn` handlers and SSR providers can safely access
 * Worker `env` (D1, flags), the incoming `Request`, and resolved public site config
 * across Cloudflare Workers, Vite dev, and Node tests.
 */
export function runWithWorkerRequestContext<T>(
  request: Request,
  env: Record<string, unknown>,
  fn: () => T,
  extras?: { readonly publicSiteConfig?: PublicSiteConfig; readonly adminLocale?: AdminBootLocale; readonly viewAs?: ViewAsPublicBanner | null },
): T {
  return storage.run(
    { request, env, publicSiteConfig: extras?.publicSiteConfig, adminLocale: extras?.adminLocale, viewAs: extras?.viewAs ?? null },
    fn,
  )
}

export function getWorkerRequestContext(): WorkerRequestContext | undefined {
  return storage.getStore()
}

export function getWorkerEnv(): Record<string, unknown> {
  return storage.getStore()?.env ?? {}
}

export function getWorkerRequest(): Request | undefined {
  return storage.getStore()?.request
}

export function getWorkerPublicSiteConfig(): PublicSiteConfig | undefined {
  return storage.getStore()?.publicSiteConfig
}

export function getWorkerAdminLocale(): AdminBootLocale | undefined {
  return storage.getStore()?.adminLocale
}

export function getWorkerViewAs(): ViewAsPublicBanner | null {
  return storage.getStore()?.viewAs ?? null
}

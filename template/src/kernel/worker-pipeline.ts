import type { StarterModule } from './contracts'

export interface WorkerLike<TEnv = Record<string, unknown>> {
  fetch(request: Request, env: TEnv, ctx?: unknown): Promise<Response>
  queue?(batch: unknown, env: TEnv, ctx?: unknown): Promise<void>
  scheduled?(controller: unknown, env: TEnv, ctx?: unknown): Promise<void>
}

/**
 * Onion-composes Worker `fetch`, `queue`, and `scheduled` handlers declared by registered
 * StarterModules around a base Worker entrypoint. Preserves full backward compatibility with
 * legacy wrappers (`withCommerce`, `media/entry.ts`, and `server.ts`).
 */
export function composeWorkerPipeline<TEnv = Record<string, unknown>>(
  base: WorkerLike<TEnv>,
  modules: readonly StarterModule[] = [],
): WorkerLike<TEnv> {
  const fetchHandlers = modules.map(mod => mod.worker?.fetch).filter((fn): fn is NonNullable<typeof fn> => Boolean(fn))
  const queueHandlers = modules.map(mod => mod.worker?.queue).filter((fn): fn is NonNullable<typeof fn> => Boolean(fn))
  const scheduledHandlers = modules
    .map(mod => mod.worker?.scheduled)
    .filter((fn): fn is NonNullable<typeof fn> => Boolean(fn))

  const hasQueue = queueHandlers.length > 0 || Boolean(base.queue)
  const hasScheduled = scheduledHandlers.length > 0 || Boolean(base.scheduled)

  return {
    async fetch(request: Request, env: TEnv, ctx?: unknown): Promise<Response> {
      if (fetchHandlers.length === 0) return base.fetch(request, env, ctx)

      let index = -1
      const dispatch = async (cursor: number): Promise<Response> => {
        if (cursor <= index) {
          throw new Error('StarterModule worker fetch middleware called next() multiple times.')
        }
        index = cursor
        if (cursor >= fetchHandlers.length) {
          return base.fetch(request, env, ctx)
        }
        return fetchHandlers[cursor]!(request, env as Record<string, unknown>, ctx, () => dispatch(cursor + 1))
      }

      return dispatch(0)
    },

    ...(hasQueue
      ? {
          async queue(batch: unknown, env: TEnv, ctx?: unknown): Promise<void> {
            for (const handler of queueHandlers) {
              await handler(batch, env as Record<string, unknown>, ctx)
            }
            if (base.queue) await base.queue(batch, env, ctx)
          },
        }
      : {}),

    ...(hasScheduled
      ? {
          async scheduled(controller: unknown, env: TEnv, ctx?: unknown): Promise<void> {
            for (const handler of scheduledHandlers) {
              await handler(controller, env as Record<string, unknown>, ctx)
            }
            if (base.scheduled) await base.scheduled(controller, env, ctx)
          },
        }
      : {}),
  }
}

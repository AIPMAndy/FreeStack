import starterWorker from '../server'
import { commerce, localPreview } from './worker.ts'
import { commerceSetupPage } from './setup-page.ts'
import type { BillingEnv } from './billing.ts'
import { officialDemo } from '../studio/site'
import { directory } from './directory.ts'
import * as accounts from './accounts.ts'
import { resolveAdminPrincipal, type AdminEnv } from '../admin/auth.ts'
import { ADMIN_PRIVATE_HEADERS } from '../admin/control-plane/http-adapter.ts'
import { resolveEffectiveRuntimeEnv } from '../admin/runtime-env.ts'
import { withViewAsGuard } from '../kernel/view-as-guard.ts'
import panelCss from '../admin/panel.css?raw'
import directoryCss from './directory.css?raw'
import directoryClient from './directory.js?raw'

/** Compose at the final Worker entrypoint, preserving its other event handlers. */
export function withCommerce<Env, Args extends unknown[], Base extends {
  fetch(request: Request, env: Env, ...args: Args): Response | Promise<Response>
}>(base: Base & { fetch(request: Request, env: Env, ...args: Args): Response | Promise<Response> }) {
  return {
    ...base,
    async fetch(request: Request, env: Env & BillingEnv & AdminEnv, ...args: Args) {
      const reqEnv = await resolveEffectiveRuntimeEnv(env)
      const execCtx = args[0] as { waitUntil?: (promise: Promise<unknown>) => void } | undefined
      const waitUntilFn = typeof execCtx?.waitUntil === 'function'
        ? (promise: Promise<unknown>) => execCtx.waitUntil!(promise)
        : undefined
      return withViewAsGuard(
        request,
        reqEnv as unknown as Parameters<typeof withViewAsGuard>[1],
        () => handleCommerceFetch(request, reqEnv, base, args),
        waitUntilFn,
      )
    },
  }
}

async function handleCommerceFetch<Env, Args extends unknown[], Base extends {
  fetch(request: Request, env: Env, ...args: Args): Response | Promise<Response>
}>(
  request: Request,
  reqEnv: Env & BillingEnv & AdminEnv,
  base: Base,
  args: Args,
): Promise<Response> {
  const env = reqEnv
  const url = new URL(request.url)
  const path = url.pathname
  const execCtx = args[0] as { waitUntil?: (promise: Promise<unknown>) => void } | undefined
  const waitUntil =
    typeof execCtx?.waitUntil === 'function'
      ? (promise: Promise<unknown>) => execCtx.waitUntil!(promise)
      : undefined
  if (path === '/owner/directory' && request.method === 'GET' && url.searchParams.get('legacy') !== '1') {
    if (officialDemo) return new Response(null, { status: 404 })
    const principal = await resolveAdminPrincipal(request, reqEnv, accounts)
    if (!principal || principal.kind === 'admin_agent') {
      return Response.json({ error: 'forbidden' }, { status: 403, headers: ADMIN_PRIVATE_HEADERS })
    }
    return new Response(null, {
      status: 302,
      headers: { ...ADMIN_PRIVATE_HEADERS, Location: '/admin/users' },
    })
  }
  if (path === '/owner/directory' || path === '/api/owner/directory' || path.startsWith('/api/owner/directory/')) {
    if (officialDemo) return new Response(null, { status: 404 })
    return directory(request, reqEnv, panelCss + directoryCss, directoryClient)
  }
  if (path.startsWith('/api/commerce/')) return commerce(request, reqEnv, undefined, waitUntil)
  if (path === '/account/setup' && ['GET', 'HEAD'].includes(request.method) && env.TEST_PROTECTION !== 'true') {
    const response = commerceSetupPage(request)
    return request.method === 'HEAD' ? new Response(null, { headers: response.headers }) : response
  }
  // The loopback preview uses the same freely available samples as an unprotected Starter.
  if (localPreview(request, reqEnv)) {
    return base.fetch(request, { ...reqEnv, DEMO_ACCESS_CODE: undefined, SESSION_SECRET: undefined } as Env, ...args)
  }
  return base.fetch(request, reqEnv, ...args)
}

export default withCommerce(starterWorker)

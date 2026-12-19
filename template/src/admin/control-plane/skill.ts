import { isAdminAgentControlPlaneEnabled } from './auth.ts'
import type { AdminControlPlaneEnv } from './contracts.ts'
import adminClientSource from './skill-assets/admin-client.mjs?raw'
import skillMarkdownSource from './skill-assets/SKILL.md?raw'

const SKILL_FILES: Readonly<Record<string, { readonly contentType: string; readonly body: string }>> = {
  'SKILL.md': {
    contentType: 'text/markdown; charset=utf-8',
    body: skillMarkdownSource,
  },
  'admin-client.mjs': {
    contentType: 'text/javascript; charset=utf-8',
    body: adminClientSource,
  },
}

/**
 * Self-hosted zero-FS Skill & CLI distribution (`GET /api/owner/agent/skill?file=SKILL.md|admin-client.mjs`).
 * Uses a query parameter (not `.md`/`.mjs` path suffixes) so Vite dev servers never hijack the route.
 */
export function handleAdminAgentSkillRequest(request: Request, env: AdminControlPlaneEnv): Response {
  if (!isAdminAgentControlPlaneEnabled(env)) {
    return Response.json(
      { error: 'not_found' },
      { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } },
    )
  }

  if (!['GET', 'HEAD'].includes(request.method.toUpperCase())) {
    return Response.json(
      { error: 'method_not_allowed' },
      {
        status: 405,
        headers: {
          Allow: 'GET, HEAD',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      },
    )
  }

  const url = new URL(request.url)
  const fileName = url.searchParams.get('file') ?? ''
  if (!Object.hasOwn(SKILL_FILES, fileName)) {
    return Response.json(
      { error: 'not_found', allowed: Object.keys(SKILL_FILES) },
      { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } },
    )
  }

  const asset = SKILL_FILES[fileName]!
  return new Response(request.method.toUpperCase() === 'HEAD' ? null : asset.body, {
    status: 200,
    headers: {
      'Content-Type': asset.contentType,
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  })
}

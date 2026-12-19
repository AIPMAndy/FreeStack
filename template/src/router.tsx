import { createRouter, defaultParseSearch, defaultStringifySearch } from '@tanstack/react-router'
import { localeRewrite } from './locale-paths'
import { routeTree } from './routeTree.gen'

// With rewrites, Router compares the rebuilt URL to the incoming public URL.
// Its default serializer converts repeated keys into one JSON array. Carry the
// original order through Router's search spreads without adding a query key.
const repeated = Symbol('repeated query')
type Search = Record<string, unknown> & { [repeated]?: { raw: string; serialized: string } }

function parseSearch(raw: string) {
  const search: Search = defaultParseSearch(raw)
  if (new URLSearchParams(raw).size > Object.keys(search).length) {
    search[repeated] = { raw, serialized: defaultStringifySearch(search) }
  }
  return search
}

function stringifySearch(search: Search) {
  const serialized = defaultStringifySearch(search)
  const original = search[repeated]
  return original && original.serialized === serialized ? original.raw : serialized
}

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    ...(localeRewrite && { rewrite: localeRewrite, parseSearch, stringifySearch }),
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}

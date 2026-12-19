#!/usr/bin/env node
/**
 * Entry point for the local zero-dependency stdio MCP bridge to a site's Site Admin MCP endpoint.
 * Delegates to runStdioMcpBridge in the sibling admin-client.mjs (concurrent in-flight requests, pure JSON-RPC stdout).
 */
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { redactSecrets, runStdioMcpBridge } from './admin-client.mjs'

export async function startBridge(argv = process.argv.slice(2)) {
  const slug = argv[0]
  if (!slug) throw new Error('Usage: node mcp-stdio-bridge.mjs <site-slug>')
  await runStdioMcpBridge(slug)
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  startBridge().catch(error => {
    process.stderr.write(redactSecrets(error instanceof Error ? error.message : String(error)) + '\n')
    process.exitCode = 1
  })
}

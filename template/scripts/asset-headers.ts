import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

// Workers Static Assets supports up to 100 rules. Never broaden a rule to /assets/*
// because fixed public files can share this directory with Vite's build output.
const maxRules = 100
const clientAsset = /^assets\/[\w.-]+-[\w-]{8}\.(?:js|css|woff2?)$/

export const assetHeaders = {
  name: 'starter-asset-headers',
  apply: 'build',
  enforce: 'post',
  generateBundle(_options, bundle) {
    const { name, config } = this.environment
    if (name !== 'client' || bundle._headers) return
    // Cloudflare joins overlapping header values. Give a project's own policy full control.
    if (config.publicDir && existsSync(join(config.publicDir, '_headers'))) return

    // Code-unit sort keeps deterministic output; prioritize executable/style chunks over
    // fonts so font additions can never push JS route chunks out of the 100-rule budget.
    const files = Object.values(bundle)
      .filter(file => file.immutable && clientAsset.test(file.fileName))
      .map(file => file.fileName)
      .sort((a, b) => {
        const aFont = /\.woff2?$/.test(a) ? 1 : 0
        const bFont = /\.woff2?$/.test(b) ? 1 : 0
        if (aFont !== bFont) return aFont - bFont
        return a < b ? -1 : a > b ? 1 : 0
      })
    if (!files.length) return
    const source = files.slice(0, maxRules)
      .map(file => '/' + file + '\n  Cache-Control: public, max-age=31536000, immutable\n')
      .join('')
    this.emitFile({ type: 'asset', fileName: '_headers', source })
  },
} satisfies Plugin

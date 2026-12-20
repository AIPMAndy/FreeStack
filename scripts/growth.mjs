import { lstat, readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { runCmo, readEvent } from './growth/cmo.mjs'
import { draft, prepareDraft } from './growth/draft.mjs'
import { configure, diagnose } from './growth/site.mjs'

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      target: { type: 'string' },
      decision: { type: 'string' },
      domain: { type: 'string' },
      'site-key': { type: 'string' },
      cookieless: { type: 'string' },
      'tag-file': { type: 'string' },
      events: { type: 'string' },
      landing: { type: 'string' },
      config: { type: 'string' },
    },
  })
  const [mode] = positionals
  if (positionals.length !== 1 || !['site', 'read-event', 'cmo', 'preview', 'draft'].includes(mode)) {
    throw new Error('Use pnpm growth site|read-event|cmo|preview|draft. See guides/growth.md.')
  }
  let result
  const target = values.target ?? process.cwd()
  if (mode === 'site') {
    result = values.decision ? await configure(target, {
      ...values, siteKey: values['site-key'], tagFile: values['tag-file'],
    }) : await diagnose(target)
  } else {
    if (!values.config || !(await lstat(values.config)).isFile()) throw new Error('Pass your private local config file with --config.')
    let config
    try { config = JSON.parse(await readFile(values.config, 'utf8')) }
    catch { throw new Error('The local config must contain a valid JSON object.') }
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('The local config must be a JSON object.')
    switch (mode) {
      case 'read-event': result = await readEvent(config, process.env.A7S_STATS_API_KEY); break
      case 'cmo':
        result = await runCmo(config, process.env.A7S_STATS_API_KEY, fetch, new Date(), {
          adminAgentKey: process.env.FREESTACK_ADMIN_AGENT_KEY,
        })
        break
      case 'preview': result = prepareDraft(target, config); break
      case 'draft': result = draft(target, config); break
    }
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n')
} catch (error) {
  process.stderr.write((error.code ? 'Could not access the requested local files.' : error.message) + '\n')
  process.exitCode = 1
}

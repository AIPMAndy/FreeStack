import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const pnpm = process.env.npm_execpath
if (!pnpm) throw new Error('Run the generated project checks with pnpm test.')
// npm and corepack installs point npm_execpath at pnpm's JavaScript entry, which runs under Node.
// The standalone build (@pnpm/exe) points it at a native executable, which must run directly.
const pnpmScript = /\.[cm]?js$/i.test(pnpm)

const commerce = existsSync('src/commerce/entry.ts')
const media = existsSync('src/features/installed/media.ts')
const marketing = existsSync('src/features/installed/marketing.ts')
const sandbox = existsSync('src/features/installed/sandbox.ts')
const render = media && existsSync('src/features/installed/launch-assistant.ts')
const env = {
  ...process.env,
  CF_SEND_TELEMETRY: 'false',
  CLOUDFLARE_CF_FETCH_ENABLED: 'false',
  STARTER_COMMERCE_ACTIVE: 'false',
  STARTER_REQUIRE_MARKETING_SSR: 'true',
}
delete env.STARTER_COMMERCE_FIXTURE
if (commerce) env.STARTER_COMMERCE_FIXTURE = process.cwd()

function run(command, args) {
  const result = spawnSync(command, args, { env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function runScript(name) {
  if (pnpmScript) run(process.execPath, [pnpm, 'run', name])
  else run(pnpm, ['run', name])
}

runScript('build')
runScript('typecheck')
if (existsSync('tests/media/runtime-hardening.mjs')) runScript('test:core')

if (commerce) runScript('test:commerce')
if (media) runScript('test:media')
if (marketing) runScript('test:marketing')
if (sandbox) runScript('test:sandbox')
if (render) run('python3', ['tests/media/render_test.py'])
runScript('test:e2e')

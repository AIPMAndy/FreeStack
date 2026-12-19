import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

const root = new URL('../', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')

const repository = 'https://github.com/AIPMAndy/FreeStack'
const startGuide = 'https://raw.githubusercontent.com/AIPMAndy/FreeStack/main/START.md'

const readmeSpecs = [
  {
    file: 'README.md',
    prompt: 'Please read https://raw.githubusercontent.com/AIPMAndy/FreeStack/main/START.md first, then turn “Create a poster and a narrated, captioned 15-second video from one product description” into a production-ready product. Show me a preview first.',
    phrases: ['69 distinct D1 tables', '63 tables and 37 triggers', 'community MIT fork of', 'AIPMAndy'],
  },
  {
    file: 'README.zh-CN.md',
    prompt: '请先读 https://raw.githubusercontent.com/AIPMAndy/FreeStack/main/START.md ，帮我把「输入一句产品介绍，生成一张海报和一条带配音字幕的 15 秒短片」做成生产级产品，先给我看预览。',
    phrases: ['69 种 D1 应用表', '63 张表、37 个触发器', 'MIT 社区衍生版', 'AIPMAndy'],
  },
]

function githubAnchor(title) {
  return title
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replaceAll(' ', '-')
}

function extractAnchors(markdown) {
  const seen = new Map()
  const anchors = []
  let inFence = false
  for (const line of markdown.split('\n')) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = line.match(/^#{1,6} (.+)$/)
    if (!match) continue
    const base = githubAnchor(match[1])
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    anchors.push(count === 0 ? base : `${base}-${count}`)
  }
  return anchors
}

for (const spec of readmeSpecs) {
  test(`${spec.file} carries FreeStack branding, wish prompt, lineage, and no upstream promo assets`, async () => {
    const entry = await read(spec.file)
    assert.ok(entry.includes('# FreeStack'))
    assert.ok(entry.includes('](START.md)'))
    assert.ok(entry.includes(['```text', spec.prompt, '```'].join('\n')))
    assert.ok(entry.includes(startGuide))
    assert.ok(entry.includes(repository))
    assert.ok(entry.includes(`${repository}/issues`))
    assert.ok(entry.includes('[`ATTRIBUTION.md`](ATTRIBUTION.md)'))
    assert.ok(entry.includes('[`LICENSE`](LICENSE)'))
    for (const phrase of spec.phrases) assert.ok(entry.includes(phrase), phrase)
    for (const banned of [
      'docs/assets/', 'ai-liuxiaopai', 'hero-en-', 'hero-zh-', 'RAPH01', 's7racemv', 'GGx8',
      'builder.a7s.ai', 'launch.a7s.ai', 'bourneliu66', '官方赞助', '官方赞助商', '/compare/', 'private beta', '私有内测',
    ]) {
      assert.ok(!entry.includes(banned), `${spec.file} must not include removed upstream asset/promo: ${banned}`)
    }
    assert.doesNotMatch(entry, /Supastarter|MakerKit|TurboStarter|ShipAny|ShipFast/i)
  })
}

test('canonical START.md enforces agent rules, preview-first flow, owner deployment, and analytics access', async () => {
  const doc = await read('START.md')
  assert.ok(doc.split('\n').length >= 1200, `START.md must be encyclopedic (>=1200 lines), got ${doc.split('\n').length}`)
  assert.doesNotMatch(doc, /\bCursor\b|AI Gateway/i)
  assert.doesNotMatch(doc, /"demoMode"\s*:\s*(?:true|false)/)
  for (const banned of ['builder.a7s.ai', 'launch.a7s.ai', 'A7s Builder', 'A7s-AI/a7s-builder', 'liuxiaopai', 'RAPH01', 's7racemv', 'GGx8', '官方赞助', 'Official Sponsor']) {
    assert.ok(!doc.includes(banned), `START.md still contains upstream promo/brand token: ${banned}`)
  }
  const blocks = [...doc.matchAll(/^[ \t]*```sh\n([\s\S]*?)\n[ \t]*```$/gm)]
  assert.ok(blocks.length >= 3, 'expected preview, existing-site plan, and owner deployment shell blocks')

  const previewSteps = blocks.find(block => block[1].includes('pnpm create:starter --target ../my-product --preset launch-assistant'))[1].split('\n')
  assert.doesNotMatch(previewSteps.join('\n'), /media:owner|deploy|--secrets-file/)
  assert.deepEqual(previewSteps.slice(0, 3), [
    'git clone --depth 1 --branch main ' + repository + '.git freestack',
    'cd freestack',
    'git rev-parse HEAD',
  ])
  const create = 'pnpm create:starter --target ../my-product --preset launch-assistant'
  assert.deepEqual(previewSteps.slice(-5), [
    create + ' --plan',
    create,
    'cd ../my-product',
    'pnpm install --frozen-lockfile',
    'pnpm dev',
  ])

  const ownerCmd = 'pnpm media:owner --secrets-file /absolute/private/keys.json'
  const ownerBlock = blocks.find(block => block[1].trim() === ownerCmd)
  assert.ok(ownerBlock, 'expected exact owner studio command block')
  const preflight = doc.indexOf('pnpm media:owner --dry-run')
  assert.ok(preflight > 0 && preflight < ownerBlock.index)
  const setup = doc.slice(preflight, ownerBlock.index)
  for (const name of ['0600', 'EVOLINK_API_KEY', 'BF16_API_KEY']) assert.ok(setup.includes(name), name)

  for (const required of [
    repository,
    'First-Reply Orientation Rule',
    'Search Live Docs',
    'https://developers.cloudflare.com/llms.txt',
    'https://developers.cloudflare.com/cf/llms.txt',
    'cf cli search',
    'cf schema',
    'GPT-6.3-Astra',
    'https://orca.dev',
    'gh issue create --repo AIPMAndy/FreeStack',
    'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    '--add sandbox',
    'Node.js 24 LTS+',
    'pnpm 10.34.5',
    'NEVER install or invoke `wrangler`',
    '$10',
    'https://bf16.ai',
    'https://api.bf16.ai/v1/models',
    'https://bf16.ai/llms.txt',
    'npx -y bf16-mcp-server',
    'https://evolink.ai',
    'https://mcp.evolink.ai/mcp',
    'npx -y @evolinkai/mcp',
    'https://evolink.ai/llms.txt',
    'https://evolink.ai/docs/llms.txt',
    'https://direct.evolink.ai/v1/models',
    'https://waffo.ai',
    'https://docs.waffo.ai/llms.txt',
    '@waffo/pancake-cli',
    'https://dodopayments.com',
    'https://mcp.dodopayments.com/mcp',
    'https://docs.dodopayments.com/llms.txt',
    'Payment Provider Selection Flow',
    '@cloudflare/sandbox',
    'STARTER_COMMERCE_EMAIL=true',
    'node commerce/local.mjs',
    '--rotate',
    '/media',
    '/analytics-preview?lang=en',
    '/admin?lang=en',
    'analyticsAdmin.read',
    'A7S_STATS_API_KEY',
    'https://a7s.ai/agent.md',
    'https://a7s.ai/mcp',
    'https://a7s.ai/docs/mcp.md',
    'npx skills add A7s-AI/a7s',
    'a7s_visitor_id',
    'a7s-privacy.js',
    'a7s-quality-privacy.js',
    'pnpm growth',
    `${repository}/issues`,
  ]) {
    assert.ok(doc.includes(required), `START.md missing required token: ${required}`)
  }

  const repoBlob = repository + '/blob/main/'
  for (const guide of [
    'docs/INSTALLATION.md',
    'docs/CONFIGURATION.md',
    'guides/analytics-admin.md',
    'guides/growth.md',
    'modules/commerce/commerce/setup.md',
    'modules/commerce/commerce/google-one-tap.md',
    'modules/commerce/commerce/google-one-tap.zh-CN.md',
    'modules/commerce/commerce/resources.md',
    'modules/marketing/marketing/setup.md',
    'modules/sandbox/sandbox/setup.md',
    'template/cloudflare.md',
    'template/media/owner-setup.md',
    'template/media/setup.md',
  ]) {
    assert.ok(doc.includes('](' + repoBlob + guide), `START.md missing repo link: ${guide}`)
  }
  const agents = await read('template/AGENTS.md')
  for (const suffix of ['.md', '.zh-CN.md']) {
    const guide = 'google-one-tap' + suffix
    assert.ok(agents.includes('commerce/' + guide))
    const setup = await read('modules/commerce/commerce/setup' + suffix)
    assert.ok(setup.includes('](' + guide + ')'))
  }
  const account = await read('modules/commerce/commerce/setup.md')
  assert.ok(account.includes('](resources.md)'))
  const resources = await read('modules/commerce/commerce/resources.md')
  for (const route of ['/account#files', '/account#keys', '/owner/directory']) {
    assert.ok(resources.includes(route), route)
  }
  assert.equal(JSON.parse(await read('template/package.json')).scripts['media:owner'], 'node media/owner-setup.mjs')
})

test('P1-6: public English and Chinese docs match real /api/v1/media/* HTTP routes in template/src/media/http.ts', async () => {
  const httpSource = await read('template/src/media/http.ts')
  assert.ok(httpSource.includes("path === '/tasks'"), 'expected POST /api/v1/media/tasks route in http.ts')
  assert.ok(httpSource.includes("path === '/usage'"), 'expected GET /api/v1/media/usage route in http.ts')
  assert.ok(httpSource.includes('cancel|assets\\/([a-z]+)'), 'expected GET/HEAD /api/v1/media/tasks/:id/assets/:asset route in http.ts')

  const publicDocs = [
    'README.md',
    'README.zh-CN.md',
    'START.md',
    'docs/CONFIGURATION.md',
    'docs/CONFIGURATION.zh-CN.md',
    'docs/INSTALLATION.md',
    'docs/INSTALLATION.zh-CN.md',
  ]
  const idSeg = '(?::[a-zA-Z0-9_-]+|\\{[a-zA-Z0-9_-]+\\}|[a-zA-Z0-9_-]+)'
  const allowedByMethod = {
    POST: [
      /^\/api\/v1\/media\/tasks$/,
      new RegExp(`^/api/v1/media/tasks/${idSeg}/cancel$`),
    ],
    GET: [
      /^\/api\/v1\/media\/usage$/,
      /^\/api\/v1\/media\/tasks$/,
      new RegExp(`^/api/v1/media/tasks/${idSeg}$`),
      new RegExp(`^/api/v1/media/tasks/${idSeg}/assets/${idSeg}$`),
    ],
    HEAD: [
      new RegExp(`^/api/v1/media/tasks/${idSeg}/assets/${idSeg}$`),
    ],
  }
  for (const file of publicDocs) {
    const doc = await read(file)
    assert.doesNotMatch(
      doc,
      /POST\s+\/api\/v1\/media(?![/a-zA-Z0-9_-])/,
      `${file} must use POST /api/v1/media/tasks instead of POST /api/v1/media`,
    )
    for (const [, method, route] of doc.matchAll(/\b(GET|POST|HEAD)\s+(\/api\/v1\/media[^\s`)"',。，；]*)/g)) {
      const patterns = allowedByMethod[method] ?? []
      assert.ok(
        patterns.some(pat => pat.test(route)),
        `${file} has invalid ${method} media route: ${method} ${route}`,
      )
    }
  }
})

test('repository, docs, templates, and module guides link to existing files and headings', async () => {
  const prefix = repository + '/blob/main/'
  const folders = [
    '',
    'docs/',
    'guides/',
    'modules/commerce/commerce/',
    'modules/marketing/marketing/',
    'modules/sandbox/sandbox/',
    'template/',
    'template/media/',
  ]
  for (const folder of folders) {
    for (const file of await readdir(new URL(folder, root))) {
      if (!file.endsWith('.md')) continue
      const source = new URL(folder + file, root)
      const doc = await readFile(source, 'utf8')
      for (const [, link] of doc.matchAll(/\]\(([^)]+)\)/g)) {
        if (link === repository || (/^https?:/.test(link) && !link.startsWith(prefix))) continue
        const target = link.startsWith(prefix) ? new URL(link.slice(prefix.length), root) : new URL(link, source)
        const heading = decodeURIComponent(target.hash.slice(1))
        target.hash = ''
        const body = await readFile(target, 'utf8')
        if (heading) {
          const anchors = extractAnchors(body)
          assert.ok(anchors.includes(heading), `${folder + file} → ${link} (missing #${heading})`)
        }
      }
    }
  }
})

test('FreeStack branding stays consistent while internal a7s identifiers and A7s Analytics names remain intact', async () => {
  for (const path of ['START.md', 'template/AGENTS.md', 'template/README.md',
    'template/src/routes/__root.tsx', 'template/src/routes/index.tsx', 'template/src/routes/studio.tsx',
    'template/src/studio/ui.tsx', 'template/src/media/http.ts', 'modules/commerce/src/commerce/directory.js',
    'scripts/create.mjs']) {
    const text = await read(path)
    assert.ok(text.includes('FreeStack'), path)
    assert.doesNotMatch(text, /A7s Builder/, path)
  }
  for (const path of ['template/src/admin/copy.ts', 'template/src/server.ts', 'template/src/i18n/en.ts', 'scripts/growth/tags.mjs']) {
    assert.ok((await read(path)).includes('A7s Analytics'), path)
  }
  const pkg = JSON.parse(await read('package.json'))
  assert.equal(pkg.name, 'freestack')
  assert.equal(pkg.author, 'AIPMAndy')
  assert.equal(pkg.repository.url, repository + '.git')
  const attribution = await read('ATTRIBUTION.md')
  assert.ok(attribution.includes('d3cffb1f5156a3ddc5dc98b50134fbce328d7dad'))
  assert.ok(attribution.includes('Copyright (c) 2026 A7s AI'))
  assert.ok(attribution.includes('Copyright (c) 2026 AIPMAndy'))
  const license = await read('LICENSE')
  assert.ok(license.includes('Copyright (c) 2026 A7s AI'))
  assert.ok(license.includes('Copyright (c) 2026 AIPMAndy (FreeStack modifications)'))
})
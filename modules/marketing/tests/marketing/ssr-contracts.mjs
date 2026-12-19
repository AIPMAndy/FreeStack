import assert from 'node:assert/strict'
import { previewPort, startPreview } from './preview.mjs'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { basename, dirname, join } from 'node:path'
import { parseFrontmatter } from '../../src/marketing/markdown.ts'

const projectRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const builtWorker = join(projectRoot, '.cloudflare/output/v1/workers/default/bundle/index.js')

// Mirror loadBlogPosts' slug and language defaults. Sample one post per language
// so the preview request count stays bounded as the blog grows.
function blogRoutes(directory) {
  const byLanguage = new Map()
  const paths = new Set()
  const entries = existsSync(directory) ? readdirSync(directory, { withFileTypes: true }) : []
  const files = entries.filter(entry => {
    if (entry.name.startsWith('.') || !entry.name.endsWith('.md')) return false
    return entry.isFile() || (entry.isSymbolicLink() && statSync(join(directory, entry.name), { throwIfNoEntry: false })?.isFile())
  })
  for (const filename of files.map(entry => entry.name).sort()) {
    const raw = readFileSync(join(directory, filename), 'utf8')
    const { frontmatter } = parseFrontmatter(raw)
    const path = '/blog/' + (frontmatter.slug || basename(filename, '.md'))
    const language = (frontmatter.lang || 'en').toLowerCase()
    paths.add(path)
    if (!byLanguage.has(language)) byLanguage.set(language, path)
  }
  let missing = '/blog/not-a-real-post-slug'
  while (paths.has(missing)) missing += '-missing'
  return { published: [...byLanguage.values()], missing }
}

const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir'

function isWindowsSymlinkPrivilegeError(error) {
  return process.platform === 'win32' && (error?.code === 'EPERM' || error?.code === 'EACCES')
}

test('blog SSR probes follow the published Markdown files, custom slugs and filename fallbacks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'marketing-blog-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  assert.deepEqual(blogRoutes(directory).published, [])
  assert.deepEqual(blogRoutes(join(directory, 'missing')).published, [])
  await mkdir(join(directory, 'folder.md'))
  for (const name of ['UPPER.MD', '.hidden.md', 'folder.md/nested.md']) {
    await writeFile(join(directory, name), '---\nlang: fr\n---\nBonjour')
  }
  await writeFile(join(directory, 'first.md'), '---\nslug: "custom-post"\n---\nHello')
  await writeFile(join(directory, 'second.md'), '---\nslug: not-a-real-post-slug\nlang: EN\n---\nHello')
  await mkdir(join(directory, 'sub'))
  await writeFile(join(directory, 'sub/source.md'), '---\nlang: zh\n---\n你好')
  await symlink(join(directory, 'sub'), join(directory, 'directory.md'), directoryLinkType)
  let fileSymlinks = true
  try {
    await symlink('sub/source.md', join(directory, 'custom-zh.md'))
    await symlink('sub/missing.md', join(directory, 'broken.md'))
  } catch (error) {
    if (!isWindowsSymlinkPrivilegeError(error)) throw error
    await rm(join(directory, 'custom-zh.md'), { force: true })
    fileSymlinks = false
    t.diagnostic('Skipped file symlink blog assertions on Windows without symlink privileges')
  }
  const routes = blogRoutes(directory)
  assert.deepEqual(
    routes.published,
    fileSymlinks ? ['/blog/custom-zh', '/blog/custom-post'] : ['/blog/custom-post'],
  )
  assert.notEqual(routes.missing, '/blog/not-a-real-post-slug')
})

// Decode React's attribute escapes exactly once, preserving literal entity text in slugs.
function canonicalHref(link) {
  const href = link.match(/\shref=(["'])(.*?)\1/i)?.[2]
  assert.ok(href, `Missing canonical href: ${link}`)
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }
  return href.replace(/&(amp|quot|apos|lt|gt|#\d+|#x[\da-fA-F]+);/g, (_, entity) =>
    entities[entity] ?? String.fromCodePoint(Number(entity.slice(1).replace(/^x/, '0x'))))
}

test('canonical href decoding handles escaped URLs without decoding twice', () => {
  const link = '<link rel="canonical" href="https://blog.example/blog/news&amp;notes&amp;amp;&#x27;s">'
  assert.equal(canonicalHref(link), "https://blog.example/blog/news&notes&amp;'s")
})

test('source routes delegate canonical URLs and expose studio links', () => {
  // Always assert source-level SEO and studio routing contracts
  const rootRoute = readFileSync(join(projectRoot, 'src/routes/__root.tsx'), 'utf8')
  assert.doesNotMatch(rootRoute, /canonicalPath\s*:\s*['"]\/['"]/, '__root.tsx must not inject root canonical')
  assert.ok(existsSync(join(projectRoot, 'src/routes/studio.tsx')), '/studio route must exist')
  const landingSource = readFileSync(join(projectRoot, 'src/marketing/LandingView.tsx'), 'utf8')
  assert.match(landingSource, /studioPath\s*=\s*defaultStudioPath/)
})

test('built SSR HTML emits at most one canonical per page, returns true 404 + noindex for missing blog posts, and keeps /studio reachable from /landing', async t => {
  if (!existsSync(builtWorker)) {
    const message = 'Missing Worker bundle. Run pnpm build before testing marketing SSR.'
    if (process.env.STARTER_REQUIRE_MARKETING_SSR === 'true') assert.fail(message)
    return t.skip(message)
  }

  const site = JSON.parse(readFileSync(join(projectRoot, 'site.config.json'), 'utf8'))
  const configuredOrigin = typeof site?.seo?.siteUrl === 'string' && site.seo.siteUrl.trim()
    ? site.seo.siteUrl.trim().replace(/\/+$/, '')
    : ''

  const server = await startPreview(projectRoot, await previewPort())
  t.after(server.close)
  const baseUrl = server.url
  const request = url => fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' })

  const blogDir = join(projectRoot, 'src/marketing/content/blog')
  const blog = blogRoutes(blogDir)
  const routes = [
    '/',
    '/studio',
    '/landing',
    '/pricing',
    '/blog',
    ...blog.published,
    '/changelog',
    '/waitlist',
    '/privacy',
    '/terms',
    '/refund',
  ]

  for (const path of routes) {
    const res = await request(`${baseUrl}${path}`)
    assert.equal(res.status, 200, `Expected HTTP 200 for ${path}`)
    const html = await res.text()
    const canonicals = [...html.matchAll(/<link[^>]+rel="canonical"[^>]*>/gi)].map(match => match[0])
    if (configuredOrigin) {
      assert.equal(canonicals.length, 1, `${path} expected 1 canonical, got ${canonicals.length}`)
      assert.equal(canonicalHref(canonicals[0]), configuredOrigin + path, `${path} canonical mismatch: ${canonicals[0]}`)
    } else {
      assert.ok(canonicals.length <= 1, `${path} must never emit duplicate canonicals`)
    }
  }

  // Missing blog article must return real HTTP 404 + noindex, nofollow + zero canonical
  const missing = await request(`${baseUrl}${blog.missing}`)
  assert.equal(missing.status, 404, 'Missing blog slug must return HTTP 404')
  assert.match(missing.headers.get('x-robots-tag') ?? '', /noindex/i)
  const missingHtml = await missing.text()
  assert.equal([...missingHtml.matchAll(/<link[^>]+rel="canonical"[^>]*>/gi)].length, 0)
  assert.match(missingHtml, /<meta[^>]+name="robots"[^>]+content="noindex, nofollow"/i)

  // /landing studio buttons must route to /studio and render the real studio shell
  const landingHtml = await (await request(`${baseUrl}/landing`)).text()
  const studioLinks = [...landingHtml.matchAll(/href="(\/studio\?lang=[^"]+)"/g)].map(match => match[1])
  assert.ok(studioLinks.length >= 3, 'Landing page must route all Studio CTAs to /studio')
  assert.doesNotMatch(landingHtml, /href="\/\?lang=/, 'Landing CTAs must not loop back to /')
  const studioHtml = await (await request(`${baseUrl}${studioLinks[0]}`)).text()
  assert.match(studioHtml, /class="studio/, '/studio must render the real studio view')
})

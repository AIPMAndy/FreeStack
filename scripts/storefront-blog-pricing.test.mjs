import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { destination, destinationWithLocale } from '../modules/commerce/src/commerce/return.ts'
import {
  buildSlugLocaleCandidates,
  normalizeBlogLocale,
  resolveBestLocaleVariant,
} from '../modules/marketing/src/marketing/blog-merge.ts'
import {
  cadenceSuffix,
  deriveOffersFromCatalogProducts,
  formatMinorCurrency,
} from '../modules/marketing/src/marketing/pricing-config.ts'
import { fixture } from '../modules/commerce/commerce/tests/fixture.ts'

const root = process.cwd()

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.md?raw')) {
      const p = fileURLToPath(new URL(specifier, context.parentURL))
      return { url: pathToFileURL(p).href + '?raw', shortCircuit: true }
    }
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) throw err
      const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : path.join(root, 'index.ts')
      const basePath = path.resolve(path.dirname(parentPath), specifier)
      const candidates = []
      if (basePath.includes('/modules/marketing/src/')) {
        candidates.push(basePath.replace('/modules/marketing/src/', '/template/src/'))
      }
      const expanded = []
      for (const c of [basePath, ...candidates]) {
        expanded.push(c, c + '.ts', c + '.tsx', path.join(c, 'index.ts'))
      }
      for (const cand of expanded) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return { url: pathToFileURL(cand).href, shortCircuit: true }
        }
      }
      throw err
    }
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.md?raw')) {
      const p = fileURLToPath(url.slice(0, -4))
      return { format: 'module', source: 'export default ' + JSON.stringify(fs.readFileSync(p, 'utf8')), shortCircuit: true }
    }
    const res = nextLoad(url, context)
    if (url.endsWith('/modules/marketing/src/marketing/content.ts') && res.source) {
      const dir = path.join(root, 'modules/marketing/src/marketing/content/blog')
      const entries = {}
      for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.md'))) {
        entries[path.join(dir, f)] = fs.readFileSync(path.join(dir, f), 'utf8')
      }
      let src = String(res.source).replace(
        /import\.meta\.glob\('\.\/content\/blog\/\*\.md',\s*\{[\s\S]*?\}\)/,
        JSON.stringify(entries),
      )
      src = src.replace(/import\.meta\.glob\([^;]*\)/g, '{}')
      return { ...res, source: src }
    }
    return res
  },
})

const { loadBlogPosts, loadMergedBlogPosts, resolveBlogPageSelection, loadPublicBlogSitemapEntries } =
  await import('../modules/marketing/src/marketing/content.ts')
const { marketingCopy } = await import('../modules/marketing/src/marketing/i18n.ts')

test('return targets preserve query and fragment parameters while rejecting external or token-bearing URLs', () => {
  assert.equal(destination('/account/billing?sku=pro-yearly'), '/account/billing?sku=pro-yearly')
  assert.equal(destination('/pricing?sku=pro-yearly&lang=fr'), '/pricing?sku=pro-yearly&lang=fr')
  assert.equal(destination('/account/redeem?code=GIFT-AAAA-BBBB-CCCC'), '/account/redeem?code=GIFT-AAAA-BBBB-CCCC')
  assert.equal(destination('/account/team#invite=token123'), '/account/team#invite=token123')
  assert.equal(destination('//evil.example'), '/account')
  assert.equal(destination('/\\evil.example'), '/account')
  assert.equal(destination('/%2f%2fevil.example'), '/account')
  assert.equal(destination('https://evil.example'), '/account')
  assert.equal(destination('/account?reset=abc&code=KEEP#login=secret'), '/account?code=KEEP')
  assert.equal(destinationWithLocale('/account/redeem?code=A-B-C-D', 'ja'), '/account/redeem?code=A-B-C-D&lang=ja')
  assert.equal(destinationWithLocale('/account#orders', 'zh'), '/account/billing?lang=zh')
})

test('pure locale selector and lifecycle truth table never mix card title with another locale body', () => {
  const stat = (lang, title) => ({ lang, status: 'published', title })
  const d1 = (lang, status, title) => ({ lang, status, title })

  const merged = buildSlugLocaleCandidates([stat('en', 'EN Static')], [d1('zh', 'published', '中文已发布')])
  assert.equal(resolveBestLocaleVariant(merged.publicCandidates, 'zh', 'en').title, '中文已发布')
  assert.equal(resolveBestLocaleVariant(merged.publicCandidates, 'en', 'en').title, 'EN Static')

  const draft = buildSlugLocaleCandidates([stat('en', 'EN Static')], [d1('en', 'draft', 'EN Draft')], { allowDraftPreview: true })
  assert.equal(resolveBestLocaleVariant(draft.publicCandidates, 'en', 'en').title, 'EN Static')
  assert.equal(resolveBestLocaleVariant(draft.previewCandidates, 'en', 'en').title, 'EN Draft')

  const archived = buildSlugLocaleCandidates([stat('en', 'EN Static')], [d1('en', 'archived', 'EN Archived')])
  assert.equal(archived.publicCandidates.length, 0)
  assert.equal(normalizeBlogLocale('ZH-cn'), 'zh')
})

test('pricing cards derive real billing cadence suffixes, JPY decimals and localized display copy', () => {
  const enCopy = marketingCopy('en').pricing
  const zhCopy = marketingCopy('zh').pricing
  const yr = deriveOffersFromCatalogProducts([
    { sku: 'pro-yr', kind: 'subscription', amount: 9900, currency: 'USD', units: 1000, interval: 'yearly' },
  ], undefined)
  assert.equal(cadenceSuffix(yr.subscription.cadence, enCopy), enCopy.perYear)
  assert.equal(yr.subscription.yearlySku, undefined)
  const wk = deriveOffersFromCatalogProducts([
    { sku: 'pass-wk', kind: 'subscription', amount: 900, currency: 'USD', units: 50, interval: 'weekly' },
  ], undefined)
  assert.equal(cadenceSuffix(wk.subscription.cadence, enCopy), enCopy.perWeek)
  const qtr = deriveOffersFromCatalogProducts([
    { sku: 'team-qtr', kind: 'subscription', amount: 3000, currency: 'USD', units: 200, interval: 'quarterly' },
  ], undefined)
  assert.equal(cadenceSuffix(qtr.subscription.cadence, zhCopy), zhCopy.perQuarter)
  assert.match(formatMinorCurrency(1000, 'JPY', 'en'), /1,000/)
})

test('D1 + static blog integration obeys draft/archive/publish truth table, locale variants, request cache, and sitemap', async () => {
  const f = fixture()
  const db = f.db
  let blogQueryCount = 0
  const countingDb = {
    prepare(sql) {
      if (sql.includes('starter_blog_posts')) blogQueryCount++
      return db.prepare(sql)
    },
  }
  const env = { COMMERCE_DB: countingDb }

  const insertD1 = (id, slug, locale, title, status, ts) =>
    f.db.prepare(
      'INSERT INTO starter_blog_posts(id, slug, locale, title, summary, body_markdown, tags_json, status, author_id, published_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).bind(id, slug, locale, title, `${title} summary`, `Body of ${title}\n\n## Part\n\nText.`, '[]', status, 'u1', ts, ts, ts)

  await f.db.batch([
    insertD1('d-en', 'shared-launch', 'en', 'English Older Launch', 'published', 1000),
    insertD1('d-zh', 'shared-launch', 'zh', '中文新版发布文章', 'published', 2000),
    insertD1('d-draft-only', 'd1-draft-only-slug', 'en', 'Unpublished Secret Draft', 'draft', 3000),
  ])

  const staticSlug = loadBlogPosts().find(post => post.lang === 'en').slug
  await insertD1('d-static-override', staticSlug, 'en', 'D1 Draft Override Title', 'draft', 2500).run()
  await insertD1('d-pub-only', 'd1-published-only-slug', 'en', 'D1 Published Announcement', 'published', 3500).run()

  const listZh = await loadMergedBlogPosts(env, { locale: 'zh' })
  const sharedZh = listZh.filter(p => p.slug === 'shared-launch')
  assert.equal(sharedZh.length, 1)
  assert.equal(sharedZh[0].lang, 'zh')
  assert.equal(sharedZh[0].title, '中文新版发布文章')

  const listEn = await loadMergedBlogPosts(env, { locale: 'en' })
  const sharedEn = listEn.filter(p => p.slug === 'shared-launch')
  assert.equal(sharedEn.length, 1)
  assert.equal(sharedEn[0].title, 'English Older Launch')

  // Card title must equal the detail page post for the same locale.
  const detailZh = await resolveBlogPageSelection('shared-launch', env, { locale: 'zh', request: new Request('https://x.test/blog/shared-launch?lang=zh') })
  assert.equal(detailZh.post?.title, sharedZh[0].title)

  // Draft override on static slug never unpublishes static publicly.
  const draftOnStatic = await resolveBlogPageSelection(staticSlug, env, { locale: 'en', request: new Request('https://x.test/blog/a') })
  assert.equal(draftOnStatic.existsPublicly, true)
  assert.equal(draftOnStatic.post?.source, 'static')
  assert.ok(listEn.some(p => p.slug === staticSlug))

  // Draft-only D1 slug hidden publicly.
  const draftOnly = await resolveBlogPageSelection('d1-draft-only-slug', env, { locale: 'en', request: new Request('https://x.test/blog/b') })
  assert.equal(draftOnly.existsPublicly, false)
  assert.equal(draftOnly.post, null)
  assert.ok(!listEn.some(p => p.slug === 'd1-draft-only-slug'))

  // Admin preview sees draft-only post while public sitemap excludes it and includes published D1 posts.
  const adminPreviewDraft = await resolveBlogPageSelection('d1-draft-only-slug', env, {
    locale: 'en', allowDraftPreview: true, request: new Request('https://x.test/blog/c'),
  })
  assert.equal(adminPreviewDraft.post?.title, 'Unpublished Secret Draft')
  const sitemap = await loadPublicBlogSitemapEntries(env)
  const paths = sitemap.map(entry => entry.path)
  assert.ok(paths.includes('/blog/d1-published-only-slug'))
  assert.ok(paths.includes('/blog/shared-launch'))
  assert.ok(!paths.includes('/blog/d1-draft-only-slug'))
  assert.ok(!paths.includes('/blog/' + staticSlug) || paths.filter(p => p === '/blog/' + staticSlug).length === 1)

  // Move static override to archived -> static does not resurrect publicly.
  f.sqlite.prepare("UPDATE starter_blog_posts SET status = 'archived' WHERE id = 'd-static-override'").run()
  const afterArchive = await resolveBlogPageSelection(staticSlug, env, { locale: 'en', request: new Request('https://x.test/blog/d') })
  assert.equal(afterArchive.existsPublicly, false)
  assert.equal(afterArchive.post, null)
  assert.ok(!(await loadMergedBlogPosts(env, { locale: 'en' })).some(p => p.slug === staticSlug))
  const sitemapAfterArchive = await loadPublicBlogSitemapEntries(env)
  assert.ok(!sitemapAfterArchive.some(entry => entry.path === '/blog/' + staticSlug))

  // Deleting the D1 tombstone restores the static article.
  f.sqlite.prepare("DELETE FROM starter_blog_posts WHERE id = 'd-static-override'").run()
  const afterDelete = await resolveBlogPageSelection(staticSlug, env, { locale: 'en', request: new Request('https://x.test/blog/e') })
  assert.equal(afterDelete.existsPublicly, true)
  assert.equal(afterDelete.post?.source, 'static')

  // Per-request caching: repeated resolution within the same Request reuses one D1 fetch.
  const beforeCached = blogQueryCount
  const sharedReq = new Request('https://x.test/blog/shared-launch?lang=zh')
  await resolveBlogPageSelection('shared-launch', env, { locale: 'zh', request: sharedReq })
  const afterFirst = blogQueryCount
  await resolveBlogPageSelection('shared-launch', env, { locale: 'zh', request: sharedReq })
  const afterSecond = blogQueryCount
  assert.equal(afterFirst - beforeCached, 1, 'first resolution queries D1 once')
  assert.equal(afterSecond, afterFirst, 'second resolution on same request uses request cache')
})

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { KNOWN_LEGACY_HASHES } from './base-upgrade.mjs'
import { planStarterUpgrade } from './upgrade.mjs'
import {
  BASELINE_SECURITY_HEADERS,
  contentDispositionForMime,
  isInlineSafeMime,
  safeStoredObjectHeaders,
  withBaselineSecurityHeaders,
} from '../template/src/kernel/security-headers.ts'
import { withRequestBodyLimit } from '../template/src/request.ts'
import {
  checkBundleBudgets,
  collectStaticClosure,
  measureClientHomeClosure,
} from '../template/scripts/bundle-budget.mjs'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const v114 = 'fa50fe975dd556203b3d71c1d836d518ee42dbe5'
const v114ServerHash = 'bbcb4588f1738221ca060ea77c794a4228da54c0f6d1b5b218484a5aaf953077'

test('withBaselineSecurityHeaders fills only missing headers, preserves stricter policies, and streams body unchanged', () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('stream-body'))
      controller.close()
    },
  })
  const response = new Response(stream, {
    status: 200,
    headers: {
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Set-Cookie': 'a=1; Path=/',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
    },
  })
  const wrapped = withBaselineSecurityHeaders(response)
  assert.equal(wrapped.body, stream, 'response body stream identity must pass through unchanged')
  assert.equal(wrapped.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(wrapped.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin')
  assert.equal(wrapped.headers.get('X-Frame-Options'), 'DENY', 'existing /admin DENY must not be overwritten')
  assert.equal(wrapped.headers.get('Content-Security-Policy'), "default-src 'self'; frame-ancestors 'none'")
  assert.equal(wrapped.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')

  // Early 301/302 redirects (immutable headers on Response.redirect) and early bypass responses get baseline headers too.
  const redirect = Response.redirect('https://example.test/zh', 301)
  const wrappedRedirect = withBaselineSecurityHeaders(redirect)
  assert.equal(wrappedRedirect.status, 301)
  assert.equal(wrappedRedirect.headers.get('Location'), 'https://example.test/zh')
  for (const [key, value] of Object.entries(BASELINE_SECURITY_HEADERS)) {
    assert.equal(wrappedRedirect.headers.get(key), value)
  }

  const noContent = withBaselineSecurityHeaders(new Response(null, { status: 204 }))
  assert.equal(noContent.status, 204)
  assert.equal(noContent.body, null)
  assert.equal(noContent.headers.get('X-Content-Type-Options'), 'nosniff')

  // Outermost server.ts and media/entry.ts must wrap responses with baseline headers.
  const serverSource = readFileSync(join(repoRoot, 'template/src/server.ts'), 'utf8')
  assert.match(serverSource, /withBaselineSecurityHeaders\(sanitizeAssetResponse\(pathname, response\)\)/)
  const mediaEntrySource = readFileSync(join(repoRoot, 'template/src/media/entry.ts'), 'utf8')
  assert.match(mediaEntrySource, /withBaselineSecurityHeaders\(/)
  assert.ok(KNOWN_LEGACY_HASHES['src/server.ts'].has(v114ServerHash), 'v1.1.4 stock server.ts hash must be in KNOWN_LEGACY_HASHES')
  assert.equal(
    KNOWN_LEGACY_HASHES['src/server.ts'].has('6f9c43bd73304ad79d47fe6d554762368b416145a648543463eade965da2d837'),
    true,
    'merged src/server.ts legacy hash set must preserve earliest legacy hash',
  )
  assert.ok(KNOWN_LEGACY_HASHES['src/server.ts'].size >= 16, 'merged src/server.ts legacy hash set must retain all >= 16 unique hashes')
})

test('withRequestBodyLimit enforces Content-Length precheck and streaming cancellation with HTTP 413', async () => {
  // 1) Content-Length precheck short-circuits before calling handler.
  let handlerCalled = false
  const precheck = await withRequestBodyLimit(
    new Request('https://example.test/upload', {
      method: 'POST',
      headers: { 'Content-Length': '5000' },
      body: 'x'.repeat(5000),
    }),
    1024,
    async bounded => {
      handlerCalled = true
      return new Response(await bounded.text())
    },
  )
  assert.equal(precheck.status, 413)
  assert.equal(handlerCalled, false)

  // 2) Chunked stream without Content-Length exceeding limit aborts upstream immediately and returns 413.
  let producedChunks = 0
  let cancelled = false
  const upstream = new ReadableStream({
    pull(controller) {
      producedChunks += 1
      if (producedChunks > 200) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array(16 * 1024))
    },
    cancel() {
      cancelled = true
    },
  }, { highWaterMark: 0 })
  const streamResponse = await withRequestBodyLimit(
    new Request('https://example.test/upload', {
      method: 'POST',
      body: upstream,
      duplex: 'half',
    }),
    32 * 1024,
    async bounded => new Response(await bounded.arrayBuffer()),
  )
  assert.equal(streamResponse.status, 413)
  assert.equal((await streamResponse.json()).error, 'body_too_large')
  assert.equal(cancelled, true, 'underlying reader.cancel() must be called immediately on limit breach')
  assert.ok(producedChunks < 40, `producer should be cancelled mid-flight, produced ${producedChunks} of 200 chunks`)

  // 3) Legitimate multipart formData() passes through cleanly, and oversized multipart aborts with 413.
  const smallForm = new FormData()
  smallForm.set('file', new File([new Uint8Array(512)], 'ok.png', { type: 'image/png' }))
  const okMultipart = await withRequestBodyLimit(
    new Request('https://example.test/upload', { method: 'POST', body: smallForm }),
    64 * 1024,
    async bounded => {
      const form = await bounded.formData()
      const file = form.get('file')
      return Response.json({ size: file.size, name: file.name })
    },
  )
  assert.equal(okMultipart.status, 200)
  assert.deepEqual(await okMultipart.json(), { size: 512, name: 'ok.png' })

  const bigForm = new FormData()
  bigForm.set('file', new File([new Uint8Array(256 * 1024)], 'big.png', { type: 'image/png' }))
  const serializedMultipart = new Response(bigForm)
  const multipartContentType = serializedMultipart.headers.get('content-type')
  const multipartBytes = new Uint8Array(await serializedMultipart.arrayBuffer())
  let multipartOffset = 0
  let multipartChunks = 0
  let multipartCancelled = false
  const chunkedMultipart = new ReadableStream({
    pull(controller) {
      if (multipartOffset >= multipartBytes.byteLength) {
        controller.close()
        return
      }
      multipartChunks += 1
      const next = multipartBytes.subarray(multipartOffset, multipartOffset + 16 * 1024)
      multipartOffset += next.byteLength
      controller.enqueue(next)
    },
    cancel() {
      multipartCancelled = true
    },
  }, { highWaterMark: 0 })
  const tooBigMultipart = await withRequestBodyLimit(
    new Request('https://example.test/upload', {
      method: 'POST',
      headers: { 'content-type': multipartContentType },
      body: chunkedMultipart,
      duplex: 'half',
    }),
    32 * 1024,
    async bounded => {
      const form = await bounded.formData()
      return Response.json({ size: form.get('file').size })
    },
  )
  assert.equal(tooBigMultipart.status, 413, 'multipart formData() over streaming limit must yield HTTP 413')
  assert.equal(multipartCancelled, true, 'oversized chunked multipart upload must cancel upstream')
  assert.ok(multipartChunks <= 4, `oversized multipart upload should abort early, read ${multipartChunks} chunks`)

  // 4) Stalled chunked stream (sends limit + 64 bytes then pauses forever) returns 413 in < 200ms and cancels upstream.
  const stallLimit = 1024
  let stallPulls = 0
  let stallCancelled = false
  const stalledStream = new ReadableStream({
    pull(controller) {
      stallPulls += 1
      if (stallPulls === 1) {
        controller.enqueue(new Uint8Array(stallLimit + 64))
        return
      }
      return new Promise(() => {})
    },
    cancel() {
      stallCancelled = true
    },
  }, { highWaterMark: 0 })
  const startedAt = performance.now()
  const stalledResponse = await withRequestBodyLimit(
    new Request('https://example.test/upload', {
      method: 'POST',
      body: stalledStream,
      duplex: 'half',
    }),
    stallLimit,
    async bounded => new Response(await bounded.arrayBuffer()),
  )
  const elapsedMs = performance.now() - startedAt
  assert.equal(stalledResponse.status, 413)
  assert.equal((await stalledResponse.json()).error, 'body_too_large')
  assert.equal(stallPulls, 1, 'oversized stream must not issue extra drain reads after limit breach')
  assert.equal(stallCancelled, true, 'stalled upstream must be cancelled on limit breach')
  assert.ok(elapsedMs < 200, `stalled oversized stream must return 413 within 200ms, took ${elapsedMs.toFixed(1)}ms`)
})

test('R2 object disposition helpers only inline safe raster/PDF and force SVG/HTML/XML to attachment + nosniff', () => {
  for (const mime of ['image/svg+xml', 'text/html', 'application/xhtml+xml', 'application/xml', 'text/xml']) {
    assert.equal(isInlineSafeMime(mime), false)
    const headers = safeStoredObjectHeaders(mime, 'payload')
    assert.match(headers['Content-Disposition'], /^attachment;/)
    assert.equal(headers['X-Content-Type-Options'], 'nosniff')
  }
  assert.match(contentDispositionForMime('image/png', 'evil.svg'), /^attachment;/)
  assert.match(contentDispositionForMime('text/plain', 'evil.html'), /^attachment;/)
  assert.match(contentDispositionForMime('application/octet-stream', 'feed.xml'), /^attachment;/)

  for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']) {
    assert.equal(isInlineSafeMime(mime), true)
    const headers = safeStoredObjectHeaders(mime, 'file.bin')
    assert.match(headers['Content-Disposition'], /^inline;/)
    assert.equal(headers['X-Content-Type-Options'], 'nosniff')
  }
  assert.match(contentDispositionForMime('image/png', 'photo.png', { download: true }), /^attachment;/)

  // Compatibility flags include global_fetch_strictly_public alongside existing flags.
  const cfConfig = readFileSync(join(repoRoot, 'template/cloudflare.config.ts'), 'utf8')
  assert.ok(cfConfig.includes("'nodejs_compat'") && cfConfig.includes("'fetch_redirect_error'") && cfConfig.includes("'global_fetch_strictly_public'"))
})

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(value))
}

test('client bundle manifest closure budget excludes admin chunks and fails closed on leaks or over-budget', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-budget-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const assetsDir = join(dir, '.cloudflare/output/v1/workers/default/assets')
  mkdirSync(join(assetsDir, '.vite'), { recursive: true })
  writeFileSync(join(assetsDir, 'entry.js'), 'export const entry = "hello world";\n'.repeat(20))
  writeFileSync(join(assetsDir, 'shared.js'), 'export const shared = "shared chunk";\n'.repeat(20))
  writeFileSync(join(assetsDir, 'admin.js'), 'export const adminSecretPanel = "' + 'admin-only-code'.repeat(500) + '";\n')

  writeJson(join(assetsDir, '.vite/manifest.json'), {
    'src/routes/index.tsx': { file: 'entry.js', imports: ['src/shared'] },
    'src/shared': { file: 'shared.js' },
    'src/routes/admin/users.tsx': { file: 'admin.js', imports: [] },
  })

  const closure = collectStaticClosure(
    JSON.parse(readFileSync(join(assetsDir, '.vite/manifest.json'), 'utf8')),
    ['src/routes/index.tsx'],
  )
  assert.deepEqual(closure, ['src/routes/index.tsx', 'src/shared'])

  const home = measureClientHomeClosure(dir)
  assert.equal(home.ok, true)
  assert.equal(home.adminRouteCount, 1)
  assert.deepEqual(home.leakedAdminKeys, [])
  assert.deepEqual(home.leakedAdminFiles, [])
  assert.ok(home.gzipBytes > 0 && home.gzipBytes < 1000)

  // Budget exceeded -> checkBundleBudgets fails even when cf check skipped.
  const overBudget = checkBundleBudgets(dir, { skipServerCheck: true, clientBudget: 5 })
  assert.equal(overBudget.ok, false)
  assert.ok(overBudget.failures.some(line => /exceeds budget/.test(line)))

  // Inject admin route into home static imports -> admin leak failure.
  writeJson(join(assetsDir, '.vite/manifest.json'), {
    'src/routes/index.tsx': { file: 'entry.js', imports: ['src/routes/admin/users.tsx'] },
    'src/routes/admin/users.tsx': { file: 'admin.js' },
  })
  const leaked = checkBundleBudgets(dir, { skipServerCheck: true })
  assert.equal(leaked.ok, false)
  assert.ok(leaked.failures.some(line => /leaks \/admin-only chunks/.test(line)))
})

test('assetsignore, vite manifest, CI and deploy prebuilt budget wiring, and Biome noRestrictedImports config', () => {
  const assetsIgnore = readFileSync(join(repoRoot, 'template/public/.assetsignore'), 'utf8')
  for (const entry of ['.vite', '.DS_Store', '._*', 'Thumbs.db']) {
    assert.ok(assetsIgnore.split('\n').includes(entry), `missing ${entry} in .assetsignore`)
  }
  assert.match(readFileSync(join(repoRoot, 'template/vite.config.ts'), 'utf8'), /manifest:\s*true/)
  assert.match(readFileSync(join(repoRoot, 'template/.github/workflows/ci.yml'), 'utf8'), /pnpm run budget:check/)
  const deploy = readFileSync(join(repoRoot, 'template/scripts/deploy.mjs'), 'utf8')
  assert.match(deploy, /prebuilt:\s*flag/)
  assert.match(deploy, /if \(!prebuilt\) cf\(\['build'\]/)
  assert.match(deploy, /assertBundleBudgets/)

  const biome = JSON.parse(readFileSync(join(repoRoot, 'template/biome.json'), 'utf8'))
  const override = biome.overrides.find(item => item.linter?.rules?.style?.noRestrictedImports)
  assert.ok(override)
  assert.equal(override.linter.rules.style.noRestrictedImports.level, 'error')
  for (const mod of ['node:fs', 'fs', 'node:child_process', 'child_process', 'node:net', 'node:tls', 'node:os']) {
    assert.ok(override.linter.rules.style.noRestrictedImports.options.paths[mod], `missing restricted path ${mod}`)
  }
  assert.ok(override.includes.includes('src/**'))
  assert.ok(override.includes.some(pattern => pattern.startsWith('!src/kernel/request-env.ts')))
  assert.ok(override.includes.some(pattern => pattern.startsWith('!src/admin') && pattern.includes('skill-assets')))
})

test('release v1.2.0 notes in UPGRADING.md and CHANGELOG.md keep accurate invariants and prepareRelease appends cleanly', async t => {
  const upMd = readFileSync(join(repoRoot, 'UPGRADING.md'), 'utf8')
  assert.ok(/^## Agent Upgrade Protocol \(6 Mandatory Steps\)/m.test(upMd))
  assert.equal((upMd.match(/^## v1\.2\.0$/gm) ?? []).length, 1, 'UPGRADING.md must contain exactly one ## v1.2.0 section')
  assert.ok(/^## v1\.1\.3\b/m.test(upMd))
  assert.ok(upMd.indexOf('## v1.2.0') < upMd.indexOf('## v1.1.3'))
  assert.match(upMd, /src\/assets\/fonts\/LICENSES/)
  assert.match(upMd, /0009_admin_platform\.sql/)
  assert.match(upMd, /\/api\/owner\/agent\/mcp/)
  assert.match(upMd, /src\/theme-fonts\.ts/)
  assert.match(upMd, /src\/styles\/design-tokens\.css/)
  assert.doesNotMatch(upMd, /\/api\/admin\/mcp/)
  assert.doesNotMatch(upMd, /`src\/fonts\.ts`/)

  const changelogMd = readFileSync(join(repoRoot, 'CHANGELOG.md'), 'utf8')
  assert.equal((changelogMd.match(/^## v1\.2\.0$/gm) ?? []).length, 1)
  assert.match(changelogMd, /static Markdown files/)
  assert.match(changelogMd, /\/api\/owner\/agent\/mcp/)
  assert.doesNotMatch(changelogMd, /\/api\/admin\/mcp/)
  assert.doesNotMatch(changelogMd, /static MDX files/)

  const pkgVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version
  assert.notEqual(pkgVersion, '1.1.4')

  // Real non-dry-run prepareRelease against an isolated git-initialized copy must prepend the next release cleanly.
  const dir = mkdtempSync(join(tmpdir(), 'release-next-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of [
    'package.json', 'template/package.json', 'template/starter.json',
    'template/src/starter-meta.ts', 'START.md', 'template/AGENTS.md', 'CHANGELOG.md', 'UPGRADING.md',
  ]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), readFileSync(join(repoRoot, file)))
  }
  mkdirSync(join(dir, '.changesets'), { recursive: true })
  writeFileSync(
    join(dir, '.changesets', 'synthetic-next.md'),
    `---\ntype: fix\nbump: patch\nupgrade:\n  action: Verify release preparation appends cleanly\n  files:\n    - template/src/starter-meta.ts\n---\n\nVerify release preparation appends the next version cleanly without duplicating prior entries.\n`,
  )
  execFileSync('git', ['init', '-q', dir])
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['-c', 'user.email=ci@example.test', '-c', 'user.name=CI', 'commit', '-qm', 'fixture'], { cwd: dir })
  const { prepareRelease } = await import('./release/prepare.mjs')
  const prepared = await prepareRelease({ repoRoot: dir, date: '2026-12-20' })
  assert.notEqual(prepared.nextVersion, pkgVersion)
  const updatedUp = readFileSync(join(dir, 'UPGRADING.md'), 'utf8')
  assert.equal((updatedUp.match(new RegExp(`^## v${prepared.nextVersion.replaceAll('.', '\\.')}$`, 'gm')) ?? []).length, 1)
  assert.ok(updatedUp.indexOf(`## v${prepared.nextVersion}`) < updatedUp.indexOf('## v1.2.0'))
  const updatedChangelog = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')
  assert.ok(updatedChangelog.indexOf(`## v${prepared.nextVersion}`) < updatedChangelog.indexOf('## v1.2.0'))
})

test('real v1.1.4 snapshot upgrades to plan with zero conflicts and accurate newFiles/starterMetaPatch', async t => {
  const hasV114 = spawnSync('git', ['-C', repoRoot, 'cat-file', '-e', v114 + '^{commit}'], { stdio: 'ignore' }).status === 0
  if (!hasV114) {
    t.skip('requires the v1.1.4 commit in local history')
    return
  }
  const work = mkdtempSync(join(tmpdir(), 'upg-v114-test-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const tarPath = join(work, 'v114.tar')
  const srcDir = join(work, 'src')
  mkdirSync(srcDir, { recursive: true })
  execFileSync('git', ['-C', repoRoot, 'archive', '-o', tarPath, v114])
  execFileSync('tar', ['-xf', tarPath, '-C', srcDir])
  assert.equal(createHash('sha256').update(readFileSync(join(srcDir, 'template/src/server.ts'))).digest('hex'), v114ServerHash)

  for (const [label, args] of [
    ['base', ['--modules', '']],
    ['commerce', ['--add', 'commerce']],
    ['full', ['--preset', 'launch-assistant', '--add', 'commerce,marketing,media,a7s']],
  ]) {
    const appDir = join(work, 'app-' + label)
    execFileSync(process.execPath, [join(srcDir, 'scripts', 'create.mjs'), '--target', appDir, ...args], { stdio: 'pipe' })
    const cli = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'upgrade.mjs'), '--target', appDir, '--plan'], {
      encoding: 'utf8',
    })
    assert.equal(cli.status, 0, `v1.1.4 ${label} upgrade --plan must exit 0: ${cli.stderr}`)
    const plan = JSON.parse(cli.stdout)
    assert.deepEqual(plan.conflicts, [], `v1.1.4 ${label} must have 0 conflicts`)
    assert.equal(plan.starterMetaPatch.version, plan.toVersion)
    assert.equal(plan.starterMetaPatch.starterJson.version, plan.toVersion)
    assert.ok(!plan.newFiles.includes('commerce/migrations/0008_consistency_and_hardening.sql') || label === 'base')
    if (label !== 'base') {
      for (const mig of ['commerce/migrations/0009_admin_platform.sql', 'commerce/migrations/0010_admin_agent_control_plane.sql', 'commerce/migrations/0011_redeem_and_invoices.sql']) {
        assert.ok(plan.newFiles.includes(mig), `${label}: ${mig} must be classified in newFiles`)
        assert.ok(plan.migrationsToApply.includes(mig), `${label}: ${mig} must be in migrationsToApply`)
        assert.ok(!plan.needsAgentMerge.includes(mig), `${label}: new migration ${mig} must not be in needsAgentMerge`)
      }
      // New route files and new scripts are clearly classified in newFiles.
      assert.ok(plan.newFiles.includes('scripts/bundle-budget.mjs'))
      assert.ok(plan.newFiles.includes('public/.assetsignore'))
      assert.ok(plan.newFiles.some(file => file.startsWith('src/routes/admin/')))
      // Customized files are never listed as pure new files.
      assert.ok(!plan.newFiles.includes('starter.json'))
    }
  }
})

test('historical v1.0.6, v1.0.7, and v1.2.0 snapshots upgrade via --plan with zero conflicts and accurate fast-forward classification', async t => {
  const work = mkdtempSync(join(tmpdir(), 'upg-hist-test-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  for (const [ver, rev] of [
    ['1.0.6', '028afaf'],
    ['1.0.7', 'c01e6bc'],
    ['1.2.0', 'fc3a397'],
  ]) {
    const hasRev = spawnSync('git', ['-C', repoRoot, 'cat-file', '-e', `${rev}^{commit}`], { stdio: 'ignore' }).status === 0
    if (!hasRev) continue
    const tarPath = join(work, `${ver}.tar`)
    const srcDir = join(work, `src-${ver}`)
    mkdirSync(srcDir, { recursive: true })
    execFileSync('git', ['-C', repoRoot, 'archive', '-o', tarPath, rev])
    execFileSync('tar', ['-xf', tarPath, '-C', srcDir])

    const appDir = join(work, `app-${ver}`)
    execFileSync(process.execPath, [join(srcDir, 'scripts', 'create.mjs'), '--target', appDir, '--add', 'commerce'], {
      stdio: 'pipe',
    })
    const cli = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'upgrade.mjs'), '--target', appDir, '--plan'], {
      encoding: 'utf8',
    })
    assert.equal(cli.status, 0, `v${ver} upgrade --plan must exit 0: ${cli.stderr}`)
    const plan = JSON.parse(cli.stdout)
    assert.deepEqual(plan.conflicts, [], `v${ver} unmodified commerce project must have 0 conflicts`)
    assert.ok(plan.needsAgentMerge.length <= 10, `v${ver} unmodified files should fast-forward into autoUpgrade instead of flooding needsAgentMerge (got ${plan.needsAgentMerge.length})`)
  }
})

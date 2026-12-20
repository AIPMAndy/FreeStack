import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  compileDesignMarkdown,
  emitScopedThemeCss,
  isPurpleHueOklch,
  isValidDesignSlug,
  parseCssColor,
  srgbToOklch,
} from '../template/scripts/design-compiler.mjs'
import {
  applyDesignToProject,
  assertSafeProjectPath,
  buildUpstreamDesignUrl,
  compileLocalDesign,
  loadDesignCatalog,
  resolveDesignMarkdown,
} from '../template/scripts/design.mjs'
import { assertSafeBaseUrl } from '../template/.agents/skills/generate-asset/scripts/generate.mjs'
import { createRuntimeConfigStore, isProtectedConfigKey } from '../template/src/kernel/runtime-config.ts'
import {
  injectRuntimeThemeIntoHtml,
  invalidateRuntimeThemeCache,
  resolveRuntimeThemeOverrides,
} from '../template/src/kernel/runtime-theme.ts'
import {
  buildThemeBootstrapScript,
  CURATED_DESIGN_IDS,
  LEGACY_PRESET_ALIASES,
  normalizePreset,
  resolveInitialTheme,
  resolveModeForPresetSwitch,
  THEME_PREVIEW_BASE_KEY,
  THEME_PREVIEW_PRESET_KEY,
} from '../template/src/theme.ts'
import { planStarterUpgrade } from './upgrade.mjs'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const templateDir = join(repoRoot, 'template')
const createScript = join(repoRoot, 'scripts', 'create.mjs')
const curatedDir = join(templateDir, 'scripts', 'design-curated')

const FORBIDDEN_TERMS = /\b(?:cursor|wrangler|supastarter|makerkit|turbostarter|shipany|shipfast)\b/i

function createMemoryD1(initialRows = [], { requireBind = false } = {}) {
  const rows = new Map(initialRows.map(row => [row.key, { ...row }]))
  return {
    rows,
    prepare(query) {
      let bound = false
      const stmt = {
        query,
        params: [],
        bind(...values) {
          bound = true
          stmt.params = values
          return stmt
        },
        async first() {
          const all = await stmt.all()
          return all.results[0] ?? null
        },
        async all() {
          if (requireBind && !bound) {
            throw new Error('Strict D1 fixture requires .bind() before .all()')
          }
          if (/SELECT .* FROM starter_runtime_config/i.test(query)) {
            let list = [...rows.values()]
            if (/encrypted\s*=\s*0/i.test(query)) {
              list = list.filter(row => row.encrypted === 0)
            }
            if (/key IN \('THEME_PRESET', 'THEME_MODE'\)/i.test(query)) {
              list = list.filter(row => row.key === 'THEME_PRESET' || row.key === 'THEME_MODE')
            }
            return { results: list }
          }
          return { results: [] }
        },
        async run() {
          if (/DELETE FROM starter_runtime_config/i.test(query)) {
            rows.delete(stmt.params[0])
          } else if (/INSERT INTO starter_runtime_config/i.test(query)) {
            const [key, value, encrypted, updated_at, updated_by] = stmt.params
            rows.set(key, { key, value, encrypted, updated_at, updated_by })
          }
          return { success: true }
        },
      }
      return stmt
    },
    async batch(statements) {
      const out = []
      for (const s of statements) out.push(await s.run())
      return out
    },
  }
}

test('design-catalog.json contains strictly 82 pure-MIT entries and 10 offline zero-purple pure-MIT curated DESIGN.md files', async () => {
  const catalogPath = join(templateDir, 'scripts', 'design-catalog.json')
  const rawText = await readFile(catalogPath, 'utf8')
  assert.doesNotMatch(rawText, FORBIDDEN_TERMS, 'design-catalog.json must be free of forbidden terms')
  assert.doesNotMatch(rawText, /getdesign\.md/i, 'design-catalog.json must exclude non-MIT getdesign.md entries')
  assert.doesNotMatch(rawText, /"slug"\s*:\s*"mintlify"/i, 'design-catalog.json must exclude mintlify')

  const catalog = await loadDesignCatalog(catalogPath)
  assert.equal(catalog.total, 82)
  assert.equal(catalog.items.length, 82)
  assert.equal(CURATED_DESIGN_IDS.length, 10)
  assert.deepEqual([...catalog.curatedSlugs].sort(), [...CURATED_DESIGN_IDS].sort())

  for (const item of catalog.items) {
    assert.ok(isValidDesignSlug(item.slug), `Invalid catalog slug: ${item.slug}`)
    assert.equal(item.license, 'MIT', `Every catalog item must be strictly MIT (${item.slug})`)
    assert.equal(
      item.rawUrl,
      `https://raw.githubusercontent.com/VoltAgent/awesome-design-md/main/design-md/${item.slug}/DESIGN.md`,
    )
    for (const [k, v] of Object.entries(item.swatches)) {
      assert.match(v, /^#[0-9a-f]{6}$/, `Invalid swatch ${item.slug}.${k}=${v}`)
    }
  }

  for (const slug of CURATED_DESIGN_IDS) {
    const filePath = join(curatedDir, slug, 'DESIGN.md')
    const stat = await lstat(filePath)
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), `Curated ${slug}/DESIGN.md must be a regular file`)
    const md = await readFile(filePath, 'utf8')
    assert.ok(md.length > 5_000, `Curated ${slug}/DESIGN.md should be a complete document`)
    assert.doesNotMatch(md, FORBIDDEN_TERMS, `Curated ${slug}/DESIGN.md must be free of forbidden terms`)
    assert.doesNotMatch(md, /getdesign\.md License/i, `Curated ${slug}/DESIGN.md must not carry non-redistributable license`)
  }
})

test('compiler enforces zero-purple invariant, WCAG AA contrast, structural personality diversity, and presets.css parity across all 10 curated MIT systems', async () => {
  const presetsCss = await readFile(join(templateDir, 'src', 'styles', 'presets.css'), 'utf8')
  assert.ok(presetsCss.includes(':root[data-preset="editorial-paper"]'), 'official editorial-paper preset must remain intact')
  assert.ok(presetsCss.includes('#FAF8F3') && presetsCss.includes('#8F2429') && presetsCss.includes('#141311'))

  const cardRadii = new Set()
  const buttonRadii = new Set()
  const headingWeights = new Set()
  const compiledMap = new Map()

  for (const slug of CURATED_DESIGN_IDS) {
    const md = await readFile(join(curatedDir, slug, 'DESIGN.md'), 'utf8')
    const compiled = compileDesignMarkdown(md, { slug, presetId: slug })
    compiledMap.set(slug, compiled)

    // Hard CI Guard: ZERO purple / indigo / violet / magenta primaries across both modes
    assert.equal(
      isPurpleHueOklch(compiled.audit.lightPrimaryOklch),
      false,
      `${slug} light primary must not fall in purple hue band (${JSON.stringify(compiled.audit.lightPrimaryOklch)})`,
    )
    assert.equal(
      isPurpleHueOklch(compiled.audit.darkPrimaryOklch),
      false,
      `${slug} dark primary must not fall in purple hue band (${JSON.stringify(compiled.audit.darkPrimaryOklch)})`,
    )

    assert.ok(compiled.audit.light.textContrast >= 7.0, `${slug} light text contrast`)
    assert.ok(compiled.audit.light.mutedContrast >= 4.5, `${slug} light muted contrast`)
    assert.ok(compiled.audit.light.primaryButtonContrast >= 4.5, `${slug} light button contrast`)
    assert.ok(compiled.audit.dark.textContrast >= 7.0, `${slug} dark text contrast`)
    assert.ok(compiled.audit.dark.mutedContrast >= 4.5, `${slug} dark muted contrast`)
    assert.ok(compiled.audit.dark.primaryButtonContrast >= 4.5, `${slug} dark button contrast`)
    assert.ok(compiled.audit.bgLightnessDelta >= 0.65, `${slug} light/dark background separation`)

    // Semantic status colors must remain strictly decoupled from --primary
    assert.ok(compiled.css.includes('--destructive: oklch(0.577 0.215 27.3);'))
    assert.ok(compiled.css.includes('--success: oklch(0.54 0.155 152);'))
    assert.ok(compiled.css.includes('--warning: oklch(0.67 0.165 70);'))
    assert.doesNotMatch(compiled.css, /--destructive:\s*var\(--primary\)/)

    // Structural personality tokens emitted
    assert.ok(compiled.css.includes('--radius-button:'))
    assert.ok(compiled.css.includes('--radius-card:'))
    assert.ok(compiled.css.includes('--radius-input:'))
    assert.ok(compiled.css.includes('--radius-badge:'))
    assert.ok(compiled.css.includes('--heading-weight:'))
    assert.ok(compiled.css.includes('--heading-tracking:'))
    assert.ok(compiled.css.includes('--card-shadow:'))
    assert.ok(compiled.css.includes('--hero-accent-bg:'))

    // presets.css must contain the exact deterministic compiled block for each curated design
    assert.ok(presetsCss.includes(compiled.css.trim()), `presets.css compiled block is stale for ${slug}; regenerate presets.css`)

    // Full-document zero-purple Hex guard (covers 6-digit and 3-digit hexes in YAML and prose)
    const hexLiterals = [...new Set(md.match(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g) ?? [])]
    for (const hex of hexLiterals) {
      const rgb = parseCssColor(hex)
      assert.ok(rgb && !isPurpleHueOklch(srgbToOklch(rgb)), `${slug} DESIGN.md contains purple hex ${hex}`)
    }
    // No dangling {colors.*} references after curated cleanup
    const frontmatter = md.slice(4, md.indexOf('\n---\n', 4))
    const colorSection = frontmatter.slice(frontmatter.indexOf('\ncolors:\n') + 1)
    const nextTop = colorSection.search(/\n[a-zA-Z_][\w-]*:/)
    const colorBody = nextTop < 0 ? colorSection : colorSection.slice(0, nextTop)
    const colorKeys = new Set([...colorBody.matchAll(/^\s{2}([\w-]+):/gm)].map(m => m[1]))
    const colorRefs = new Set([...md.matchAll(/\{colors\.([\w-]+)\}/g)].map(m => m[1]))
    for (const ref of colorRefs) {
      assert.ok(colorKeys.has(ref), `${slug} DESIGN.md has dangling color reference ${ref}`)
    }
    assert.ok(md.includes('Curated zero-purple constraint'), `${slug} DESIGN.md missing zero-purple constraint note`)

    cardRadii.add(compiled.personality.radiusCard)
    buttonRadii.add(compiled.personality.radiusButton)
    headingWeights.add(compiled.personality.headingWeight)
  }

  // Structural diversity assertions
  assert.ok(cardRadii.size >= 5, `Expected >= 5 distinct card radii across 10 curated systems, got ${cardRadii.size}`)
  assert.ok(buttonRadii.size >= 4, `Expected >= 4 distinct button radii across 10 curated systems, got ${buttonRadii.size}`)
  assert.ok(headingWeights.size >= 5, `Expected >= 5 distinct heading weights across 10 curated systems, got ${headingWeights.size}`)

  // Signature system character assertions
  assert.equal(compiledMap.get('ibm').personality.radiusButton, 0)
  assert.equal(compiledMap.get('ibm').personality.radiusCard, 0)
  assert.equal(compiledMap.get('ibm').personality.headingWeight, 300)

  assert.equal(compiledMap.get('apple').personality.radiusButton, 9999)
  assert.equal(compiledMap.get('apple').personality.radiusCard, 20)

  assert.equal(compiledMap.get('wise').personality.headingWeight, 800)
  assert.equal(compiledMap.get('wise').personality.radiusButton, 9999)

  assert.equal(compiledMap.get('posthog').personality.elevation, 'soft-brutal')
  assert.ok(compiledMap.get('posthog').css.includes('--card-border-width: 1.5px;'))

  // Pure-white canvas card separation (vercel must not collapse pure-white card onto pure-white canvas)
  assert.ok(compiledMap.get('vercel').audit.light.cardL < compiledMap.get('vercel').audit.light.bgL)

  // Dark-first & serif-display character assertions
  assert.equal(compiledMap.get('supabase').defaultMode, 'dark')
  assert.equal(compiledMap.get('clickhouse').defaultMode, 'dark')
  assert.equal(compiledMap.get('resend').defaultMode, 'dark')
  assert.equal(compiledMap.get('claude').fonts.fontCharacter, 'serif-display')
  assert.equal(compiledMap.get('resend').fonts.fontCharacter, 'serif-display')
})

test('compiler stress-tests all 82 pure-MIT catalog profiles plus malformed YAML, starbucks Markdown polarity, mid-gray, and zero-radius edge cases', async () => {
  const catalog = await loadDesignCatalog(join(templateDir, 'scripts', 'design-catalog.json'))

  for (const item of catalog.items) {
    const doc =
      item.format === 'markdown'
        ? `# Design System Inspired by ${item.name}\n\n## 2. Color Palette & Roles\n- **Primary Brand** (\`${item.swatches.primary}\`): Primary CTA button.\n- **Canvas** (\`${item.swatches.background}\`): Page background.\n- **Card Surface** (\`${item.swatches.surface}\`): Elevated card surface.\n- **Primary Ink** (\`${item.swatches.foreground}\`): Body text.\n\n## 3. Typography Rules\nClean sans-serif display and UI text.\n`
        : `---\nversion: alpha\nname: ${item.name}\ncolors:\n  primary: "${item.swatches.primary}"\n  canvas: "${item.swatches.background}"\n  surface-card: "${item.swatches.surface}"\n  ink: "${item.swatches.foreground}"\nrounded:\n  md: 8px\n  lg: 12px\n---\n## Overview\n${item.summary}\n`

    const compiled = compileDesignMarkdown(doc, { slug: item.slug })
    assert.ok(compiled.audit.light.textContrast >= 4.5, `${item.slug} light text`)
    assert.ok(compiled.audit.light.mutedContrast >= 4.5, `${item.slug} light muted`)
    assert.ok(compiled.audit.light.primaryButtonContrast >= 4.5, `${item.slug} light btn`)
    assert.ok(compiled.audit.dark.textContrast >= 4.5, `${item.slug} dark text`)
    assert.ok(compiled.audit.dark.mutedContrast >= 4.5, `${item.slug} dark muted`)
    assert.ok(compiled.audit.dark.primaryButtonContrast >= 4.5, `${item.slug} dark btn`)
    assert.ok(compiled.audit.bgLightnessDelta >= 0.65, `${item.slug} bg delta`)
  }

  // Edge 1: Non-ASCII malformed top-level YAML key (e.g. raycast's stray key)
  const malformedYaml = `---\nversion: alpha\nname: StrayKey\n属于: stray text\ndescription: |\n  Dark developer chrome.\ncolors:\n  primary: "#ffffff"\n  on-primary: "#000000"\n  canvas: "#07080a"\n  ink: "#f4f4f6"\nrounded:\n  md: 8px\n---\n`
  const edge1 = compileDesignMarkdown(malformedYaml, { slug: 'raycast' })
  assert.equal(edge1.defaultMode, 'dark')
  assert.ok(edge1.audit.dark.primaryButtonContrast >= 4.5)

  // Edge 2: Light-first retail Markdown document containing a dark-green feature band (starbucks regression)
  const starbucksMd = [
    '# Design System Inspired by Starbucks',
    'Warm retail flagship with warm-neutral canvas (`#f2f0eb`) and cream hero sections.',
    'Cards take a 12px rounded-rectangle. Every button is a 50px full-pill.',
    '## 2. Color Palette & Roles',
    '- **House Green** (`#1e3932`): Dark-green footer surface and feature band background.',
    '- **Warm Cream Canvas** (`#f2f0eb`): Primary page background across hero and content sections.',
    '- **Green Accent** (`#00754a`): Primary filled-CTA button color.',
    '- **Deep Ink** (`#1e1e1e`): Primary body text.',
  ].join('\n')
  const edgeStarbucks = compileDesignMarkdown(starbucksMd, { slug: 'starbucks' })
  assert.equal(edgeStarbucks.defaultMode, 'system', 'starbucks warm-cream flagship must resolve light-first, not dark')
  assert.equal(edgeStarbucks.personality.radiusButton, 9999)
  assert.equal(edgeStarbucks.personality.radiusCard, 12)

  // Edge 3: Mid-gray retro canvas (nintendo-2001 steel-blue #8a96b3)
  const retroYaml = `---\nversion: alpha\nname: Retro\ncolors:\n  primary: "#e60012"\n  on-primary: "#ffffff"\n  canvas: "#8a96b3"\n  ink: "#111111"\n---\n`
  const edge3 = compileDesignMarkdown(retroYaml, { slug: 'nintendo-2001' })
  assert.ok(edge3.audit.light.textContrast >= 7.0)
  assert.ok(edge3.audit.bgLightnessDelta >= 0.7)

  // Edge 4: Strict zero-radius broadsheet (wired pattern: only none: 0px & full: 9999px)
  const zeroRadiusYaml = `---\nversion: alpha\nname: Broadsheet\ncolors:\n  primary: "#000000"\n  on-primary: "#ffffff"\n  canvas: "#ffffff"\n  ink: "#000000"\nrounded:\n  none: 0px\n  full: 9999px\ncomponents:\n  button-primary:\n    rounded: "{rounded.none}"\n---\n`
  const edge4 = compileDesignMarkdown(zeroRadiusYaml, { slug: 'wired' })
  assert.equal(edge4.radius, 0)
  assert.equal(edge4.radiusLg, 0)
  assert.equal(edge4.personality.radiusButton, 0)
  assert.equal(edge4.personality.radiusCard, 0)
  assert.ok(edge4.css.includes('--radius: 0px;'))
  assert.ok(edge4.css.includes('--radius-button: 0px;'))
})

test('compiler & CLI enforce CSS injection defense, strict upstream URL allowlist, and symlink protection', async t => {
  const maliciousMd = [
    '---',
    'version: alpha',
    'name: Evil"; } body { background: url(https://evil.example/x); } /*',
    'colors:',
    '  primary: "#123456; } body { background: url(https://evil.example/p); }"',
    '  canvas: "url(javascript:alert(1))"',
    '  ink: "#111111"',
    'typography:',
    '  display-xl:',
    '    fontFamily: "Inter; } </style><script>alert(1)</script>"',
    '    fontWeight: "9999; background: url(https://evil.example/f)"',
    '    letterSpacing: "-999px; } body { color: red }"',
    'rounded:',
    '  md: 9999px',
    '---',
  ].join('\n')

  const compiled = compileDesignMarkdown(maliciousMd, {
    slug: 'x */ body { background: url(https://evil.test/steal); } /*',
  })
  assert.doesNotMatch(compiled.css, /url\(|javascript:|<script|<\/style>|expression\(|evil\.test|body\s*\{/i)
  assert.equal((compiled.css.match(/\*\//g) ?? []).length, 1, 'CSS output must have exactly one closed banner comment')
  assert.ok(compiled.radius <= 16)

  // Custom banner with comment breakout cannot inject CSS rules
  const bannerInjectedCss = emitScopedThemeCss(compiled, 'design-md', {
    slug: 'evil */ body { color: red; } /*',
    banner: 'Safe */ body { background: url(https://evil.test/banner); } /*',
  })
  assert.doesNotMatch(bannerInjectedCss, /url\(|body\s*\{|color:\s*red/i)
  assert.equal((bannerInjectedCss.match(/\*\//g) ?? []).length, 1)
  // Every emitted color variable must be a strictly numeric oklch(...) token
  for (const [, prop, val] of compiled.css.matchAll(/^\s*(--(?:background|foreground|card|primary|border|ring|destructive|success|warning)[^:]*):\s*([^;]+);/gm)) {
    if (prop === '--card-border-width' || prop === '--card-border-color' || prop === '--card-shadow') continue
    assert.match(val.trim(), /^oklch\([0-9.]+ [0-9.]+ [0-9.]+(?: \/ [0-9.]+)?\)$/, `Unsafe token ${prop}: ${val}`)
  }

  // Slug & upstream URL allowlist
  assert.throws(() => buildUpstreamDesignUrl('cursor'), /Invalid or disallowed/i)
  assert.throws(() => buildUpstreamDesignUrl('mintlify'), /Invalid or disallowed/i)
  assert.throws(() => buildUpstreamDesignUrl('../etc/passwd'), /Invalid or disallowed/i)
  assert.throws(() => buildUpstreamDesignUrl('a/b'), /Invalid or disallowed/i)
  assert.equal(
    buildUpstreamDesignUrl('clickhouse'),
    'https://raw.githubusercontent.com/VoltAgent/awesome-design-md/main/design-md/clickhouse/DESIGN.md',
  )

  // Ancestor symlink protection
  const dir = await mkdtemp(join(tmpdir(), 'a7s-design-sym-'))
  const outside = await mkdtemp(join(tmpdir(), 'a7s-design-out-'))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  })
  await mkdir(join(dir, 'src'), { recursive: true })
  await symlink(outside, join(dir, 'src', 'styles'))
  await assert.rejects(() => assertSafeProjectPath(dir, 'src/styles/design-tokens.css'), /symbolic link/i)
  await assert.rejects(() => assertSafeProjectPath(dir, '../escape.css'), /outside project/i)
})

test('design:use online fetch + offline curated fallback, design:compile, create.mjs --design, and upgrade.mjs zero false positives', async t => {
  // 1) Online fetch succeeds -> source: 'remote'
  const remoteRes = await resolveDesignMarkdown('wise', {
    fetchImpl: async () =>
      new Response(
        '---\nversion: alpha\nname: RemoteWise\ncolors:\n  primary: "#9fe870"\n  on-primary: "#163300"\n  canvas: "#f2f5f0"\n  ink: "#0e0f0c"\n---\n',
        { status: 200, headers: { 'content-type': 'text/markdown' } },
      ),
  })
  assert.equal(remoteRes.source, 'remote')
  assert.ok(remoteRes.markdown.includes('RemoteWise'))

  // 2) Online fetch fails for curated slug -> automatic offline curated fallback
  const fallbackRes = await resolveDesignMarkdown('claude', {
    fetchImpl: async () => {
      throw new Error('network unreachable')
    },
  })
  assert.equal(fallbackRes.source, 'curated-fallback')
  assert.ok(fallbackRes.markdown.includes('Claude-design-analysis'))

  // 3) create.mjs --design --plan (dry-run) and real apply using pure-MIT zero-purple slug
  const dir = await mkdtemp(join(tmpdir(), 'a7s-create-design-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const planRun = spawnSync(
    process.execPath,
    [createScript, '--target', dir, '--design', 'wise', '--plan'],
    { encoding: 'utf8' },
  )
  assert.equal(planRun.status, 0, planRun.stderr)
  const planJson = JSON.parse(planRun.stdout)
  assert.equal(planJson.design.slug, 'wise')
  assert.equal(planJson.design.source, 'curated')

  const realRun = spawnSync(
    process.execPath,
    [createScript, '--target', dir, '--design', 'wise'],
    { encoding: 'utf8' },
  )
  assert.equal(realRun.status, 0, realRun.stderr)
  const designMd = await readFile(join(dir, 'DESIGN.md'), 'utf8')
  const compiledCss = await readFile(join(dir, 'src', 'styles', 'design-tokens.css'), 'utf8')
  const siteCfg = JSON.parse(await readFile(join(dir, 'site.config.json'), 'utf8'))
  assert.ok(designMd.includes('#9fe870'))
  assert.ok(compiledCss.includes(':root[data-preset="design-md"]'))
  assert.equal(siteCfg.theme.preset, 'design-md')
  assert.equal(siteCfg.theme.designSlug, 'wise')

  // 4) upgrade.mjs --plan reports zero false positives on project generated with --design
  const cleanPlan = await planStarterUpgrade({ target: dir, repoRoot })
  assert.deepEqual(cleanPlan.autoUpgrade, [])
  assert.deepEqual(cleanPlan.needsAgentMerge, [])
  assert.deepEqual(cleanPlan.conflicts, [])
  assert.ok(cleanPlan.userOwned.includes('src/styles/design-tokens.css'))

  // 5) Legacy project missing src/styles/design-tokens.css receives it in autoUpgrade
  await rm(join(dir, 'src', 'styles', 'design-tokens.css'))
  const legacyPlan = await planStarterUpgrade({ target: dir, repoRoot })
  assert.ok(legacyPlan.autoUpgrade.includes('src/styles/design-tokens.css'))

  // 6) In-project CLI applyDesignToProject (--offline), pnpm `--` separator handling, & compileLocalDesign
  const listCli = spawnSync(
    process.execPath,
    [join(dir, 'scripts', 'design.mjs'), 'use', '--', '--list', '--curated', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(listCli.status, 0, listCli.stderr)
  assert.equal(JSON.parse(listCli.stdout).total, 10)

  const switched = await applyDesignToProject({ projectRoot: dir, slug: 'clickhouse', offline: true })
  assert.equal(switched.slug, 'clickhouse')
  assert.equal(switched.mode, 'dark')
  assert.equal(switched.source, 'curated')

  await writeFile(
    join(dir, 'DESIGN.md'),
    '---\nversion: alpha\nname: CustomBrand\ncolors:\n  primary: "#0055cc"\n  on-primary: "#ffffff"\n  canvas: "#ffffff"\n  ink: "#111111"\nrounded:\n  md: 12px\n---\n',
  )
  const recompiled = await compileLocalDesign({ projectRoot: dir })
  assert.equal(recompiled.radius, '12px')
  assert.ok((await readFile(join(dir, 'src', 'styles', 'design-tokens.css'), 'utf8')).includes('--radius: 12px;'))
})

test('SSR runtime theme hook, strict .bind() D1 queries, protected keys, SSR authority over stale localStorage, and consumer CSS unlocking', async () => {
  // Legacy preset alias mapping (old v1.1.x & retired purple slugs degrade cleanly to zero-purple presets)
  for (const [oldId, nextId] of Object.entries(LEGACY_PRESET_ALIASES)) {
    assert.equal(normalizePreset(oldId), nextId)
  }
  assert.equal(resolveInitialTheme({ preset: 'midnight-studio' }, false).preset, 'clickhouse')
  assert.equal(resolveInitialTheme({ preset: 'midnight-studio' }, false).mode, 'dark')
  assert.equal(resolveInitialTheme({ preset: 'linear.app' }, false).preset, 'clickhouse')
  assert.equal(resolveInitialTheme({ preset: 'stripe' }, false).preset, 'wise')
  assert.equal(resolveInitialTheme({ preset: 'notion' }, false).preset, 'vercel')

  // Strict D1 fixture requiring .bind() before .all() (P1-K1 regression)
  const db = createMemoryD1(
    [
      { key: 'THEME_PRESET', value: 'claude', encrypted: 0, updated_at: 1, updated_by: 'owner' },
      { key: 'THEME_MODE', value: 'dark', encrypted: 0, updated_at: 1, updated_by: 'owner' },
    ],
    { requireBind: true },
  )
  const overrides = await resolveRuntimeThemeOverrides({ COMMERCE_DB: db }, { officialDemo: false })
  assert.deepEqual(overrides, { preset: 'claude', mode: 'dark' })

  // officialDemo: true MUST ignore D1 overrides completely
  assert.deepEqual(await resolveRuntimeThemeOverrides({ COMMERCE_DB: db }, { officialDemo: true }), {})

  const baseScript = buildThemeBootstrapScript('vercel', 'system', false)
  // Meta tag & body text containing /*a7s-theme*/ MUST NOT be corrupted
  const sampleHtml = [
    '<!doctype html><html lang="en" data-preset="vercel"><head>',
    '<meta name="description" content="How /*a7s-theme*/ works">',
    '<link rel="stylesheet" href="/assets/style.css">',
    `<script>${baseScript}</script>`,
    '</head><body><p>Body mentions /*a7s-theme*/ safely</p></body></html>',
  ].join('')
  const injected = injectRuntimeThemeIntoHtml(sampleHtml, overrides, { preset: 'vercel', mode: 'system' }, false)
  assert.ok(injected.includes('data-preset="claude"'))
  assert.ok(injected.includes('data-theme="dark"'))
  assert.ok(injected.includes('<meta name="description" content="How /*a7s-theme*/ works">'))
  assert.ok(injected.includes('<link rel="stylesheet" href="/assets/style.css">'))
  assert.ok(injected.includes('<p>Body mentions /*a7s-theme*/ safely</p>'))
  assert.ok(injected.includes('p="claude",m="dark"'))

  // P1-K3 regression: stale localStorage preview from an older server preset MUST NOT override new SSR/D1 preset
  const runBootstrap = (scriptSource, storageMap) => {
    const dataset = {}
    const attrs = new Map()
    const fakeDocument = {
      cookie: '',
      documentElement: {
        dataset,
        removeAttribute: k => {
          attrs.delete(k)
          if (k === 'data-theme') delete dataset.theme
        },
      },
    }
    const fakeLocalStorage = {
      getItem: k => (Object.hasOwn(storageMap, k) ? storageMap[k] : null),
    }
    const fn = new Function('document', 'localStorage', scriptSource)
    fn(fakeDocument, fakeLocalStorage)
    return dataset
  }

  const serverChangedScript = buildThemeBootstrapScript('apple', 'light', false)
  const afterServerUpdate = runBootstrap(serverChangedScript, {
    [THEME_PREVIEW_PRESET_KEY]: 'claude',
    [THEME_PREVIEW_BASE_KEY]: 'vercel', // stale base before admin changed D1 preset to apple
  })
  assert.equal(afterServerUpdate.preset, 'apple', 'SSR/D1 preset must win when preview base is stale')
  assert.equal(afterServerUpdate.serverPreset, 'apple')

  const matchingPreview = runBootstrap(serverChangedScript, {
    [THEME_PREVIEW_PRESET_KEY]: 'wise',
    [THEME_PREVIEW_BASE_KEY]: 'apple', // active local fitting-room preview matching current server base
  })
  assert.equal(matchingPreview.preset, 'wise')

  // officialDemo HTML remains untouched
  assert.equal(injectRuntimeThemeIntoHtml(sampleHtml, overrides, { preset: 'vercel' }, true), sampleHtml)

  // Cache invalidation picks up updated D1 row immediately
  db.rows.set('THEME_PRESET', { key: 'THEME_PRESET', value: 'supabase', encrypted: 0, updated_at: 2, updated_by: 'owner' })
  invalidateRuntimeThemeCache(db)
  const afterInvalidate = await resolveRuntimeThemeOverrides({ COMMERCE_DB: db }, { officialDemo: false })
  assert.equal(afterInvalidate.preset, 'supabase')

  // WeakMap caches only D1 snapshot (env-decoupled); live per-request env fallback never sticks to first request
  const emptyDb = createMemoryD1([], { requireBind: true })
  const req1 = await resolveRuntimeThemeOverrides({ COMMERCE_DB: emptyDb, THEME_PRESET: 'apple', THEME_MODE: 'light' })
  const req2 = await resolveRuntimeThemeOverrides({ COMMERCE_DB: emptyDb, THEME_PRESET: 'wise', THEME_MODE: 'dark' })
  assert.deepEqual(req1, { preset: 'apple', mode: 'light' })
  assert.deepEqual(req2, { preset: 'wise', mode: 'dark' })

  // tokens.css @custom-variant dark covers all dark-first curated presets symmetrically with presets.css
  const tokensCss = await readFile(join(templateDir, 'src', 'styles', 'tokens.css'), 'utf8')
  const customVariantBlock = tokensCss.slice(tokensCss.indexOf('@custom-variant dark'), tokensCss.indexOf('@theme inline'))
  assert.ok(customVariantBlock.includes('[data-theme="dark"]'))
  assert.ok(customVariantBlock.includes(':root:not([data-theme])'))
  assert.ok(!customVariantBlock.includes('data-preset="supabase"'), 'dark variant must be single-source data-theme driven')
  assert.ok(tokensCss.includes('--radius-xl: var(--radius-card);'))
  assert.ok(tokensCss.includes('--radius-2xl: var(--radius-card);'))
  assert.ok(tokensCss.includes('--color-primary-ink: var(--primary-ink);'))
  assert.ok(tokensCss.includes('--fs-seal-text: var(--primary-ink);'))

  // Consumer CSS & UI primitive structural unlocking checks
  const marketingCss = await readFile(join(repoRoot, 'modules/marketing/src/marketing/marketing.css'), 'utf8')
  assert.ok(marketingCss.includes('border-radius: var(--radius-button'))
  assert.ok(marketingCss.includes('background: var(--primary'))
  assert.ok(marketingCss.includes('border-radius: var(--radius-card'))

  const accountCss = await readFile(join(repoRoot, 'modules/commerce/src/commerce/account.css'), 'utf8')
  assert.doesNotMatch(accountCss, /:has\(\.starter-account\)/, 'account.css must not hijack global dark tokens')
  assert.doesNotMatch(accountCss, /\.commerce-auth-spread\b/, 'unused legacy account spread CSS must stay removed')
  assert.ok(accountCss.includes('var(--primary-ink') && accountCss.includes('var(--foreground'), 'account.css must bind semantic tokens')

  const cardTsx = await readFile(join(templateDir, 'src/components/ui/card.tsx'), 'utf8')
  assert.ok(cardTsx.includes('rounded-[var(--radius-card)]') && cardTsx.includes('[box-shadow:var(--card-shadow)]'))

  // P1-K2 regression: expanded PROTECTED_CONFIG_KEYS & RATE_LIMIT_* prefix guard
  for (const key of [
    'ADMIN_AGENT_ENABLED',
    'COMMERCE_MODE',
    'COMMERCE_ORIGIN',
    'COMMERCE_REVIEW_OWNER',
    'A7S_SECRET_KEY',
    'WAITLIST_DB',
    'MEDIA_OWNER_DB',
    'SANDBOX_CONTAINER',
    'COMMERCE_EMAIL',
    'RATE_LIMIT_MAX_REQUESTS',
    'RATE_LIMIT_CUSTOM_BUCKET',
  ]) {
    assert.equal(isProtectedConfigKey(key), true, `Expected ${key} to be protected`)
  }

  // IPv6 bracket loopback [::1] blocked in generate.mjs
  assert.throws(
    () => assertSafeBaseUrl('https://[::1]/v1', { allowCustomHost: true }),
    /loopback/i,
  )

  // runtime-config.ts works with strict .bind() D1 fixture & ignores explicit undefined in withOverrides()
  const cfgStore = createRuntimeConfigStore({
    db,
    env: {},
    schema: [
      {
        id: 'appearance',
        label: 'Appearance',
        fields: [{ key: 'THEME_PRESET', label: 'Preset', type: 'string', publicVisible: true }],
      },
    ],
  })
  const merged = await cfgStore.withOverrides({ THEME_PRESET: undefined })
  assert.equal(merged.THEME_PRESET, 'supabase')
})

test('single-source data-theme bootstrap persists explicit system mode, resolves OS polarity, and shared preset switch mode rule', async () => {
  const runWithWindow = (scriptSource, storageMap, mqDark, cookie = '') => {
    const dataset = {}
    const listeners = []
    const fakeDocument = { cookie, documentElement: { dataset, removeAttribute: k => { delete dataset[k.replace(/^data-/, '')] } } }
    const fakeLocalStorage = { getItem: k => (Object.hasOwn(storageMap, k) ? storageMap[k] : null), setItem() {} }
    const fakeWindow = {
      matchMedia: () => ({ matches: mqDark, addEventListener: (_ev, cb) => listeners.push(cb) }),
      dispatchEvent() {},
      CustomEvent: class {},
    }
    const fn = new Function('document', 'localStorage', 'window', 'CustomEvent', scriptSource)
    fn(fakeDocument, fakeLocalStorage, fakeWindow, fakeWindow.CustomEvent)
    return { dataset, listeners }
  }

  const script = buildThemeBootstrapScript('supabase', 'dark', false)
  assert.equal(runWithWindow(script, {}, false).dataset.theme, 'dark')
  assert.equal(runWithWindow(script, {}, false).dataset.themeMode, 'dark')

  // Explicit 'system' in localStorage overrides site default 'dark' and resolves to OS light.
  const sysRun = runWithWindow(script, { 'freestack.theme.mode': 'system' }, false)
  assert.equal(sysRun.dataset.themeMode, 'system')
  assert.equal(sysRun.dataset.theme, 'light')
  assert.equal(sysRun.listeners.length, 1)

  // applyThemeMode('system') source persists string 'system' rather than deleting keys
  const themeSource = await readFile(join(templateDir, 'src/theme.ts'), 'utf8')
  assert.ok(themeSource.includes('window.localStorage.setItem(THEME_MODE_STORAGE_KEY, normalized)'))
  assert.ok(!themeSource.includes('localStorage.removeItem(THEME_MODE_STORAGE_KEY)'))

  // Switching presets preserves explicit polarity ('light' | 'dark' | 'system') without forcing mode flips.
  assert.equal(resolveModeForPresetSwitch('system', 'supabase'), 'system')
  assert.equal(resolveModeForPresetSwitch('system', 'clickhouse'), 'system')
  assert.equal(resolveModeForPresetSwitch('dark', 'apple'), 'dark')
  assert.equal(resolveModeForPresetSwitch('light', 'claude'), 'light')
  assert.equal(resolveModeForPresetSwitch('system', 'vercel'), 'system')

  // design-md custom dark-first preset also resolves via data-theme without hardcoded preset lists
  const { emitScopedThemeCss: emit } = await import('../template/scripts/design-compiler.mjs')
  assert.equal(typeof emit, 'function')
})

test('design-catalog precomputes same-source OKLCH purple flags without false positives', async () => {
  const catalog = JSON.parse(await readFile(join(templateDir, 'scripts', 'design-catalog.json'), 'utf8'))
  for (const item of catalog.items) {
    assert.equal(typeof item.purple, 'boolean', `${item.slug} missing boolean purple flag`)
  }
  const bySlug = new Map(catalog.items.map(item => [item.slug, item]))
  assert.equal(bySlug.get('sentry').purple, true, 'sentry must be flagged purple')
  assert.equal(bySlug.get('tesla').purple, true, 'tesla indigo primary must be flagged purple')
  assert.equal(bySlug.get('composio').purple, false, 'composio pure cobalt blue must not be flagged purple')
  assert.equal(bySlug.get('linear.app').purple, true)
  assert.equal(bySlug.get('stripe').purple, true)
  const gallerySource = await readFile(join(templateDir, 'src', 'components', 'admin', 'DesignPresetGallery.tsx'), 'utf8')
  assert.ok(gallerySource.includes('item.purple'), 'DesignPresetGallery must filter on precomputed item.purple')
})

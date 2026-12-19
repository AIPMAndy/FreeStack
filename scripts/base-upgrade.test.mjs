import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  extractTopLevelRuntimeExports,
  hasTopLevelRuntimeExport,
  stripJsCommentsAndStrings,
} from './base-upgrade.mjs'
import { extractTopLevelRuntimeExportsFallback } from './export-scanner.mjs'

const root = process.cwd()
const offlineFixture = join(root, 'scripts', 'fixtures', 'legacy-base-v1')
const sha256 = value => createHash('sha256').update(value).digest('hex')

/**
 * Simulates a legacy project whose runtime dependencies (`package.json`) and Tailwind v4 Vite config
 * (`vite.config.ts`) were already upgraded via `upgrade:starter`, while shared source files
 * (`src/analytics.ts`, `src/seo.ts`, `src/commerce/*`) remain at legacy versions for contract testing.
 */
function copyUpgradedRuntimeFixture(dest) {
  cpSync(offlineFixture, dest, { recursive: true })
  syncUpgradedRuntimeBase(dest)
}

function syncUpgradedRuntimeBase(dest) {
  const currentPkg = JSON.parse(readFileSync(join(root, 'template', 'package.json'), 'utf8'))
  const targetPkgPath = join(dest, 'package.json')
  const targetPkg = JSON.parse(readFileSync(targetPkgPath, 'utf8'))
  targetPkg.dependencies = { ...currentPkg.dependencies, ...(targetPkg.dependencies ?? {}) }
  targetPkg.devDependencies = { ...currentPkg.devDependencies, ...(targetPkg.devDependencies ?? {}) }
  writeFileSync(targetPkgPath, JSON.stringify(targetPkg, null, 2) + '\n', 'utf8')
  writeFileSync(join(dest, 'vite.config.ts'), readFileSync(join(root, 'template', 'vite.config.ts')))
}

test('NI1 offline: upgrades unmodified legacy base files, preserves custom home, rejects commented-out fake exports, and preserves CommerceNavigation on --add a7s', t => {
  const work = mkdtempSync(join(tmpdir(), 'a7s-base-upgrade-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  // Unit check: lexer & top-level runtime export parser rejects comments, strings, templates, regex literals,
  // character-class slashes, type-only exports, and nested block text — while preserving division & real exports!
  const fakeExportSource = [
    '// TODO: export async function initAnalytics() {}',
    '/* export function recordWaitlistSignup() {} */',
    'const doc = "export async function initAnalytics()"',
    'const tpl = `export function recordWaitlistSignup() ${1 + 1}`',
    'const pat = /export async function initAnalytics()/',
    'const charClass = /a[/]b/g; const x = /export async function initAnalytics()/',
    'export type initAnalytics = () => void',
    'function nested() { const s = 1; /* block */ }',
    'const ratio = a / b',
    'export function realHelper() { return true }',
    'export const realConst = 42',
    'const localFn = () => {}; export { localFn as renamedExport, type FakeType }',
  ].join('\n')
  const stripped = stripJsCommentsAndStrings(fakeExportSource)
  assert.doesNotMatch(stripped, /initAnalytics\s*\(/)
  assert.doesNotMatch(stripped, /recordWaitlistSignup/)
  assert.match(stripped, /export function realHelper/)
  const runtimeExports = extractTopLevelRuntimeExports(fakeExportSource)
  assert.equal(runtimeExports.has('initAnalytics'), false)
  assert.equal(runtimeExports.has('recordWaitlistSignup'), false)
  assert.equal(runtimeExports.has('FakeType'), false)
  assert.equal(runtimeExports.has('realHelper'), true)
  assert.equal(runtimeExports.has('realConst'), true)
  assert.equal(runtimeExports.has('renamedExport'), true)

  // Real division & divide-assign operators immediately preceding a real export MUST NOT be misclassified as regex literals!
  const divisionThenExport = 'const ratio = a / b;\nexport async function initAnalytics() {}\n'
  assert.equal(hasTopLevelRuntimeExport(divisionThenExport, 'initAnalytics'), true)
  const divAssignThenExport = 'let x = 10; x /= 2;\nexport async function initAnalytics() {}\n'
  assert.equal(hasTopLevelRuntimeExport(divAssignThenExport, 'initAnalytics'), true)

  // R5-9 unit checks: `export default function initAnalytics()` only exports 'default', never named 'initAnalytics';
  // regex literal starting with `=` (`/=;export .../`) is scanned as regex, never as divide-assign + statement!
  const defaultFnExports = extractTopLevelRuntimeExports('export default async function initAnalytics() {}\nexport default class Foo {}\n')
  assert.equal(defaultFnExports.has('default'), true)
  assert.equal(defaultFnExports.has('initAnalytics'), false)
  assert.equal(defaultFnExports.has('Foo'), false)
  assert.equal(hasTopLevelRuntimeExport('const pat = /=;export async function initAnalytics()/\n', 'initAnalytics'), false)
  assert.equal(hasTopLevelRuntimeExport('export type initAnalytics = () => void;\n', 'initAnalytics'), false)

  // Case A0 (P0-U2): Un-upgraded legacy base missing Tailwind v4 / Base UI / React Query runtime dependencies
  // MUST fail closed on `create.mjs --add marketing` (--plan AND apply) with exit 1 and 0 file writes!
  {
    const appUnupgraded = join(work, 'legacy-unupgraded-p0-u2')
    cpSync(offlineFixture, appUnupgraded, { recursive: true })
    writeFileSync(join(appUnupgraded, 'vite.config.ts'), "import { defineConfig } from 'vite'\nexport default defineConfig({})\n", 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appUnupgraded, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 1, 'P0-U2: un-upgraded legacy base --plan must exit 1')
    const pJson = JSON.parse(pRun.stdout)
    assert.ok(pJson.conflicts?.some(item => item.path === 'package.json' && item.missing.some(m => m.includes('@tailwindcss/vite'))))
    assert.ok(pJson.conflicts?.some(item => item.path === 'vite.config.ts'))
    const aRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appUnupgraded, '--add', 'marketing',
    ], { encoding: 'utf8' })
    assert.equal(aRun.status, 1, 'P0-U2: un-upgraded legacy base apply must exit 1')
    assert.equal(existsSync(join(appUnupgraded, 'src', 'routes', 'pricing.tsx')), false, 'P0-U2: must write 0 files')
  }

  // Case A: Offline legacy fixture (with upgraded runtime base) -> customize homepage -> --add marketing,credit-packs upgrades base & keeps home exact.
  const appA = join(work, 'legacy-app-a')
  copyUpgradedRuntimeFixture(appA)
  const homePath = join(appA, 'src', 'routes', 'index.tsx')
  writeFileSync(homePath, readFileSync(homePath, 'utf8') + '\n// custom-homepage-marker-ni1\n', 'utf8')
  const homeHashBefore = sha256(readFileSync(homePath))

  const planOut = JSON.parse(execFileSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appA, '--add', 'marketing,credit-packs', '--plan',
  ], { encoding: 'utf8' }))
  assert.ok(Array.isArray(planOut.upgrades))
  assert.ok(planOut.upgrades.includes('src/analytics.ts'))
  assert.ok(planOut.upgrades.includes('src/seo.ts'))
  assert.equal(planOut.conflicts, undefined)

  const applyOut = JSON.parse(execFileSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appA, '--add', 'marketing,credit-packs',
  ], { encoding: 'utf8' }))
  assert.ok(applyOut.upgrades.includes('src/analytics.ts'))
  assert.ok(applyOut.upgrades.includes('src/seo.ts'))
  assert.equal(sha256(readFileSync(homePath)), homeHashBefore, 'Customized homepage SHA-256 must stay identical')
  assert.match(readFileSync(join(appA, 'src', 'analytics.ts'), 'utf8'), /export async function initAnalytics/)
  assert.match(readFileSync(join(appA, 'src', 'seo.ts'), 'utf8'), /\bnoindex\?: boolean/)

  // Case B: Customized src/analytics.ts with commented-out export must NOT fool conflict detection and must write 0 marketing routes.
  const appB = join(work, 'legacy-app-b')
  copyUpgradedRuntimeFixture(appB)
  const analyticsB = join(appB, 'src', 'analytics.ts')
  writeFileSync(
    analyticsB,
    readFileSync(analyticsB, 'utf8') +
      '\n// TODO: export async function initAnalytics() and export function recordWaitlistSignup()\n' +
      '/* export async function initAnalytics() {} */\n',
    'utf8',
  )

  const conflictPlanRun = spawnSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appB, '--add', 'marketing', '--plan',
  ], { encoding: 'utf8' })
  assert.equal(conflictPlanRun.status, 1, '--plan with conflicts must exit with code 1')
  const conflictPlan = JSON.parse(conflictPlanRun.stdout)
  assert.ok(Array.isArray(conflictPlan.conflicts))
  const analyticsConflict = conflictPlan.conflicts.find(item => item.path === 'src/analytics.ts')
  assert.ok(analyticsConflict)
  assert.ok(analyticsConflict.missing.includes('export initAnalytics()'))

  const failedApply = spawnSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appB, '--add', 'marketing',
  ], { encoding: 'utf8' })
  assert.equal(failedApply.status, 1)
  assert.match(failedApply.stderr, /Incompatible customized base files detected/)
  assert.equal(existsSync(join(appB, 'src', 'routes', 'pricing.tsx')), false, 'Marketing routes must not be written on conflict')

  // Case B2: Regex literal fake export (`const pat = /export async function initAnalytics()/`) must ALSO fail --plan (exit 1) & apply (exit 1) without writing pricing.tsx!
  const appRegex = join(work, 'legacy-app-regex')
  copyUpgradedRuntimeFixture(appRegex)
  const analyticsRegex = join(appRegex, 'src', 'analytics.ts')
  writeFileSync(
    analyticsRegex,
    readFileSync(analyticsRegex, 'utf8') +
      '\nconst pat = /export async function initAnalytics()/\n' +
      'const pat2 = /a[/]b/g; const pat3 = /export function recordWaitlistSignup()/\n',
    'utf8',
  )
  const regexPlanRun = spawnSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appRegex, '--add', 'marketing', '--plan',
  ], { encoding: 'utf8' })
  assert.equal(regexPlanRun.status, 1, '--plan with regex-spoofed export conflict must exit 1')
  const regexPlan = JSON.parse(regexPlanRun.stdout)
  assert.ok(regexPlan.conflicts?.some(item => item.path === 'src/analytics.ts' && item.missing.includes('export initAnalytics()')))
  const regexApplyRun = spawnSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appRegex, '--add', 'marketing',
  ], { encoding: 'utf8' })
  assert.equal(regexApplyRun.status, 1)
  assert.equal(existsSync(join(appRegex, 'src', 'routes', 'pricing.tsx')), false, 'Marketing routes must not be written on regex conflict')

  // Case B2b (R5-9): `export default async function initAnalytics() {}`, `const pat = /=;export async function initAnalytics()/`,
  // and `export type initAnalytics = () => void;` must ALL fail --plan (exit 1) & apply (exit 1) without writing pricing.tsx;
  // valid `let x = 10; x /= 2;\nexport async function initAnalytics() {}` must pass cleanly!
  for (const [label, snippet] of [
    ['default-fn', '\nexport default async function initAnalytics() {}\n'],
    ['regex-eq', '\nconst pat = /=;export async function initAnalytics()/\n'],
    ['type-only', '\nexport type initAnalytics = () => void;\n'],
  ]) {
    const appCase = join(work, `legacy-app-${label}`)
    copyUpgradedRuntimeFixture(appCase)
    const analyticsFile = join(appCase, 'src', 'analytics.ts')
    writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + snippet, 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appCase, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 1, `${label}: --plan must exit 1`)
    const pJson = JSON.parse(pRun.stdout)
    assert.ok(pJson.conflicts?.some(item => item.path === 'src/analytics.ts' && item.missing.includes('export initAnalytics()')), label)
    const aRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appCase, '--add', 'marketing',
    ], { encoding: 'utf8' })
    assert.equal(aRun.status, 1, `${label}: apply must exit 1`)
    assert.equal(existsSync(join(appCase, 'src', 'routes', 'pricing.tsx')), false, `${label}: must write 0 marketing routes`)
  }
  {
    const appDivAssign = join(work, 'legacy-app-div-assign-ok')
    copyUpgradedRuntimeFixture(appDivAssign)
    const analyticsFile = join(appDivAssign, 'src', 'analytics.ts')
    writeFileSync(
      analyticsFile,
      readFileSync(analyticsFile, 'utf8') + '\nlet x = 10; x /= 2;\nexport async function initAnalytics() {}\n',
      'utf8',
    )
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appDivAssign, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 0, `valid divide-assign + real export must pass --plan: ${pRun.stderr}`)
  }

  // R6-6: Local type/interface/import-type re-exported via `export { initAnalytics }` MUST fail --plan & apply (exit 1, 0 writes),
  // while legitimate declaration merging (`type initAnalytics = ...; async function initAnalytics() {} export { initAnalytics }`) MUST pass!
  assert.equal(hasTopLevelRuntimeExport('type initAnalytics = () => void;\nexport { initAnalytics }\n', 'initAnalytics'), false)
  assert.equal(hasTopLevelRuntimeExport('interface initAnalytics { (): void }\nexport { initAnalytics }\n', 'initAnalytics'), false)
  assert.equal(hasTopLevelRuntimeExport("import type { initAnalytics } from './other';\nexport { initAnalytics }\n", 'initAnalytics'), false)
  assert.equal(hasTopLevelRuntimeExport("import { type initAnalytics } from './other';\nexport { initAnalytics }\n", 'initAnalytics'), false)
  assert.equal(hasTopLevelRuntimeExport('declare function initAnalytics(): void;\nexport { initAnalytics }\n', 'initAnalytics'), false)
  assert.equal(
    hasTopLevelRuntimeExport('type initAnalytics = () => void;\nasync function initAnalytics() {}\nexport { initAnalytics }\n', 'initAnalytics'),
    true,
  )
  assert.equal(
    hasTopLevelRuntimeExport('export { initAnalytics };\nasync function initAnalytics() {}\n', 'initAnalytics'),
    true,
  )

  for (const [label, snippet] of [
    ['type-export-list', '\ntype initAnalytics = () => void;\nexport { initAnalytics }\n'],
    ['interface-export-list', '\ninterface initAnalytics { (): void }\nexport { initAnalytics }\n'],
    ['import-type-export-list', "\nimport type { initAnalytics } from './other';\nexport { initAnalytics }\n"],
  ]) {
    const appCase = join(work, `legacy-app-r6-6-${label}`)
    copyUpgradedRuntimeFixture(appCase)
    const analyticsFile = join(appCase, 'src', 'analytics.ts')
    writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + snippet, 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appCase, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 1, `R6-6 ${label}: --plan must exit 1`)
    const pJson = JSON.parse(pRun.stdout)
    assert.ok(pJson.conflicts?.some(item => item.path === 'src/analytics.ts' && item.missing.includes('export initAnalytics()')), label)
    const aRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appCase, '--add', 'marketing',
    ], { encoding: 'utf8' })
    assert.equal(aRun.status, 1, `R6-6 ${label}: apply must exit 1`)
    assert.equal(existsSync(join(appCase, 'src', 'routes', 'pricing.tsx')), false, `R6-6 ${label}: must write 0 files`)
  }
  {
    const appMerged = join(work, 'legacy-app-r6-6-decl-merge-ok')
    copyUpgradedRuntimeFixture(appMerged)
    const analyticsFile = join(appMerged, 'src', 'analytics.ts')
    writeFileSync(
      analyticsFile,
      readFileSync(analyticsFile, 'utf8') + '\ntype initAnalytics = () => void;\nasync function initAnalytics() {}\nexport { initAnalytics }\n',
      'utf8',
    )
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appMerged, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 0, `R6-6 declaration merging must pass --plan: ${pRun.stderr}`)
  }

  // R7-3: Structured variable-declaration parser skips full initializers, generic type args (`new Map<string, T>()`),
  // destructuring defaults, and `as` / `satisfies` type assertions without polluting valueBindings, while allowing
  // valid multi-variable declarations, comparison operators (`a < b`), and declaration merging.
  assert.equal(
    hasTopLevelRuntimeExport('type initAnalytics = () => void; const hooks = new Map<string, initAnalytics>();\nexport { initAnalytics }\n', 'initAnalytics'),
    false,
  )
  assert.equal(
    hasTopLevelRuntimeExport('type initAnalytics = () => void; const hooks = new Map<string, initAnalytics>()\nexport { initAnalytics }\n', 'initAnalytics'),
    false,
  )
  assert.equal(
    hasTopLevelRuntimeExport('type initAnalytics = () => void; const { a = new Map<string, initAnalytics>(), b } = obj;\nexport { initAnalytics }\n', 'initAnalytics'),
    false,
  )
  assert.equal(
    hasTopLevelRuntimeExport('type initAnalytics = () => void; const x = fn<string, initAnalytics>() as Record<string, initAnalytics>, y = 1;\nexport { initAnalytics }\n', 'initAnalytics'),
    false,
  )
  assert.equal(
    hasTopLevelRuntimeExport('type initAnalytics = () => void; const x = fn<string, Array<initAnalytics>>() satisfies Record<string, initAnalytics>;\nexport { initAnalytics }\n', 'initAnalytics'),
    false,
  )
  assert.equal(
    hasTopLevelRuntimeExport('const a = new Map<string, number>(), initAnalytics = async () => {};\nexport { initAnalytics }\n', 'initAnalytics'),
    true,
  )
  assert.equal(
    hasTopLevelRuntimeExport('const ok = a < b, initAnalytics = async () => {};\nexport { initAnalytics }\n', 'initAnalytics'),
    true,
  )
  assert.equal(
    hasTopLevelRuntimeExport('const ok = a < b && c > d, initAnalytics = async () => {};\nexport { initAnalytics }\n', 'initAnalytics'),
    true,
  )
  assert.equal(
    hasTopLevelRuntimeExport('type initAnalytics = () => void; async function initAnalytics() {}\nexport { initAnalytics }\n', 'initAnalytics'),
    true,
  )

  for (const [label, snippet] of [
    ['generic-map-semi', '\ntype initAnalytics = () => void; const hooks = new Map<string, initAnalytics>();\nexport { initAnalytics }\n'],
    ['generic-map-asi', '\ntype initAnalytics = () => void; const hooks = new Map<string, initAnalytics>()\nexport { initAnalytics }\n'],
    ['destruct-default-generic', '\ntype initAnalytics = () => void; const { a = new Map<string, initAnalytics>(), b } = obj;\nexport { initAnalytics }\n'],
    ['fn-generic-as-record', '\ntype initAnalytics = () => void; const x = fn<string, initAnalytics>() as Record<string, initAnalytics>, y = 1;\nexport { initAnalytics }\n'],
  ]) {
    const appCase = join(work, `legacy-app-r7-3-${label}`)
    copyUpgradedRuntimeFixture(appCase)
    const analyticsFile = join(appCase, 'src', 'analytics.ts')
    writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + snippet, 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appCase, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 1, `R7-3 ${label}: --plan must exit 1`)
    const pJson = JSON.parse(pRun.stdout)
    assert.ok(pJson.conflicts?.some(item => item.path === 'src/analytics.ts' && item.missing.includes('export initAnalytics()')), label)
    const aRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appCase, '--add', 'marketing',
    ], { encoding: 'utf8' })
    assert.equal(aRun.status, 1, `R7-3 ${label}: apply must exit 1`)
    assert.equal(existsSync(join(appCase, 'src', 'routes', 'pricing.tsx')), false, `R7-3 ${label}: must write 0 files`)
  }
  for (const [label, snippet] of [
    ['multi-var-after-generic', '\nconst a = new Map<string, number>(), initAnalytics = async () => {};\nexport { initAnalytics }\n'],
    ['multi-var-after-lt', '\nconst ok = a < b, initAnalytics = async () => {};\nexport { initAnalytics }\n'],
    ['decl-merge-inline', '\ntype initAnalytics = () => void; async function initAnalytics() {}\nexport { initAnalytics }\n'],
  ]) {
    const appOk = join(work, `legacy-app-r7-3-ok-${label}`)
    copyUpgradedRuntimeFixture(appOk)
    const analyticsFile = join(appOk, 'src', 'analytics.ts')
    writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + snippet, 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appOk, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 0, `R7-3 ${label}: valid export must pass --plan: ${pRun.stderr}`)
  }

  // R8-3 & R8-4: Both primary SWC stripTypeScriptTypes path AND recursive-descent fallback path
  // must reject union type assertions, angle-bracket assertions, and optional-call generics when
  // `initAnalytics` is type-only, while accepting real exports after generic arrows or union assertions.
  const r83Negatives = [
    ['union-as', 'type initAnalytics = () => void; const hooks = {} as Record<string, initAnalytics> | undefined;\nexport { initAnalytics }\n'],
    ['angle-assert', 'type initAnalytics = () => void; const m = <Map<string, initAnalytics>>new Map();\nexport { initAnalytics }\n'],
    ['optional-call-generic', 'type initAnalytics = () => void; const r = hookMap?.<string, initAnalytics>();\nexport { initAnalytics }\n'],
  ]
  const r84Positives = [
    ['generic-arrow-comma', 'const pair = <K, V>(key: K, value: V) => [key, value], initAnalytics = async (_options?: unknown) => {};\nexport { initAnalytics }\n'],
    ['union-as-comma', 'const hooks = {} as Record<string, unknown> | undefined, initAnalytics = async (_options?: unknown) => {};\nexport { initAnalytics }\n'],
  ]
  for (const [label, snippet] of r83Negatives) {
    assert.equal(hasTopLevelRuntimeExport(snippet, 'initAnalytics'), false, `R8-3 primary ${label}`)
    assert.equal(extractTopLevelRuntimeExportsFallback(snippet).has('initAnalytics'), false, `R8-3 fallback ${label}`)
    const appCase = join(work, `legacy-app-r8-3-${label}`)
    copyUpgradedRuntimeFixture(appCase)
    const analyticsFile = join(appCase, 'src', 'analytics.ts')
    writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + '\n' + snippet, 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appCase, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 1, `R8-3 ${label}: --plan must exit 1`)
    const pJson = JSON.parse(pRun.stdout)
    assert.ok(pJson.conflicts?.some(item => item.path === 'src/analytics.ts' && item.missing.includes('export initAnalytics()')), label)
    const aRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appCase, '--add', 'marketing',
    ], { encoding: 'utf8' })
    assert.equal(aRun.status, 1, `R8-3 ${label}: apply must exit 1`)
    assert.equal(existsSync(join(appCase, 'src', 'routes', 'pricing.tsx')), false, `R8-3 ${label}: must write 0 files`)
  }
  for (const [label, snippet] of r84Positives) {
    assert.equal(hasTopLevelRuntimeExport(snippet, 'initAnalytics'), true, `R8-4 primary ${label}`)
    assert.equal(extractTopLevelRuntimeExportsFallback(snippet).has('initAnalytics'), true, `R8-4 fallback ${label}`)
    const appOk = join(work, `legacy-app-r8-4-${label}`)
    copyUpgradedRuntimeFixture(appOk)
    const analyticsFile = join(appOk, 'src', 'analytics.ts')
    writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + '\n' + snippet, 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appOk, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 0, `R8-4 ${label}: --plan must exit 0: ${pRun.stderr}`)
    const aRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appOk, '--add', 'marketing',
    ], { encoding: 'utf8' })
    assert.equal(aRun.status, 0, `R8-4 ${label}: apply must exit 0: ${aRun.stderr}`)
    assert.equal(existsSync(join(appOk, 'src', 'routes', 'pricing.tsx')), true, `R8-4 ${label}: marketing routes must be written`)
  }

  // R9-3: Member property access ending in a JS keyword (`.default`, `.async`, `?.default`, `.return`)
  // followed by TS type assertion (`as` / `satisfies`) and an ASI newline (no semicolon) MUST still allow
  // the next line's top-level `export` in BOTH primary (SWC strip) and fallback scanners!
  const r93Positives = [
    ['dot-default-as', 'const lang = { default: "en" }.default as string\nexport async function initAnalytics(_options?: unknown) {}\n'],
    ['dot-default-satisfies', 'const lang = { default: "en" }.default satisfies string\nexport async function initAnalytics(_options?: unknown) {}\n'],
    ['dot-async-as', 'const enabled = { async: true }.async as boolean\nexport async function initAnalytics(_options?: unknown) {}\n'],
    ['optchain-default-as', 'const opt = ({ default: "en" } as { default: string } | undefined)?.default as string\nexport async function initAnalytics(_options?: unknown) {}\n'],
    ['dot-return-as', 'const val = { return: "ok" }.return as string\nexport async function initAnalytics(_options?: unknown) {}\n'],
    ['dot-default-as-semi', 'const lang = { default: "en" }.default as string;\nexport async function initAnalytics(_options?: unknown) {}\n'],
  ]
  for (const [label, snippet] of r93Positives) {
    assert.equal(hasTopLevelRuntimeExport(snippet, 'initAnalytics'), true, `R9-3 primary ${label}`)
    assert.equal(extractTopLevelRuntimeExportsFallback(snippet).has('initAnalytics'), true, `R9-3 fallback ${label}`)
    const appOk = join(work, `legacy-app-r9-3-${label}`)
    copyUpgradedRuntimeFixture(appOk)
    const analyticsFile = join(appOk, 'src', 'analytics.ts')
    writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + '\n' + snippet, 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appOk, '--add', 'marketing', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 0, `R9-3 ${label}: --plan must exit 0: ${pRun.stderr}`)
    const aRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appOk, '--add', 'marketing',
    ], { encoding: 'utf8' })
    assert.equal(aRun.status, 0, `R9-3 ${label}: apply must exit 0: ${aRun.stderr}`)
    assert.equal(existsSync(join(appOk, 'src', 'routes', 'pricing.tsx')), true, `R9-3 ${label}: marketing routes must be written`)
  }
  // Same-line illegal syntax (no newline/semicolon after `.default`) and real `export default function` must still be rejected.
  assert.equal(hasTopLevelRuntimeExport('const x = a.default export function initAnalytics() {}\n', 'initAnalytics'), false)
  assert.equal(extractTopLevelRuntimeExportsFallback('const x = a.default export function initAnalytics() {}\n').has('initAnalytics'), false)
  assert.equal(hasTopLevelRuntimeExport('export default function initAnalytics() {}\n', 'initAnalytics'), false)
  assert.equal(extractTopLevelRuntimeExportsFallback('export default function initAnalytics() {}\n').has('initAnalytics'), false)

  // Case B3: Legacy Commerce project (0001..0006 + legacy billing.ts) receiving `--add marketing` MUST NOT receive dangling 0008 migration;
  // explicit `--add credit-packs` on legacy billing.ts (even with spoofed TODO comments OR spoofed SQL string constants!) must report a SHA-256 pairing conflict before writing 0007/0008.
  const appLegacyComm = join(work, 'legacy-commerce-app')
  copyUpgradedRuntimeFixture(appLegacyComm)
  mkdirSync(join(appLegacyComm, 'src', 'commerce'), { recursive: true })
  mkdirSync(join(appLegacyComm, 'commerce', 'migrations'), { recursive: true })
  writeFileSync(join(appLegacyComm, 'src', 'commerce', 'entry.ts'), 'export default {}\n', 'utf8')
  writeFileSync(join(appLegacyComm, 'src', 'commerce', 'billing.ts'), 'export async function applyEvent() {}\n', 'utf8')
  writeFileSync(join(appLegacyComm, 'commerce', 'migrations', '0006_auth_and_audit.sql'), '-- legacy\n', 'utf8')

  const addMktOnly = spawnSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appLegacyComm, '--add', 'marketing',
  ], { encoding: 'utf8' })
  assert.equal(addMktOnly.status, 0, addMktOnly.stderr)
  assert.equal(existsSync(join(appLegacyComm, 'commerce', 'migrations', '0008_consistency_and_hardening.sql')), false,
    'Adding marketing alone must never inject 0008 into a legacy Commerce project')

  // R5-7 & R6-5: Spoofed comments AND spoofed string literals (`const migrationNotes = 'INSERT INTO ...'`)
  // AND prior-release billing.ts (e.g. 4c3f313 missing 0008) must ALL fail exact SHA-256 pairing check with exit 1 & 0 writes!
  for (const [label, billingContent] of [
    [
      'comment-spoof',
      'export async function applyEvent() {}\n' +
        '// TODO migrate starter_active_service_windows and starter_pending_renewals\n' +
        '/* INSERT INTO starter_active_service_windows INSERT INTO starter_pending_renewals INSERT INTO starter_payment_event_details INSERT INTO starter_early_refunds */\n',
    ],
    [
      'string-spoof',
      'export async function applyEvent() {}\n' +
        "const migrationNotes = 'INSERT INTO starter_active_service_windows INSERT INTO starter_pending_renewals INSERT INTO starter_payment_event_details INSERT INTO starter_early_refunds'\n",
    ],
    [
      'stale-4c3f313-order',
      readFileSync(join(root, 'modules', 'commerce', 'src', 'commerce', 'billing.ts'), 'utf8')
        .replace('order_revision_conflict', 'stale_pre_r6_billing_runtime'),
    ],
  ]) {
    const appSpoof = join(work, `legacy-commerce-${label}`)
    cpSync(appLegacyComm, appSpoof, { recursive: true })
    writeFileSync(join(appSpoof, 'src', 'commerce', 'billing.ts'), billingContent, 'utf8')
    const pRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appSpoof, '--add', 'credit-packs', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(pRun.status, 1, `R6-5 ${label}: --plan must exit 1`)
    const pJson = JSON.parse(pRun.stdout)
    assert.ok(pJson.conflicts?.some(item => item.path === 'src/commerce/billing.ts' && item.missing.some(m => m.includes('SHA-256'))), label)
    const aRun = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appSpoof, '--add', 'credit-packs',
    ], { encoding: 'utf8' })
    assert.equal(aRun.status, 1, `R6-5 ${label}: apply must exit 1`)
    assert.equal(existsSync(join(appSpoof, 'commerce', 'migrations', '0007_integrity_and_verification.sql')), false,
      `R6-5 ${label}: must not write 0007 on SHA-256 mismatch`)
    assert.equal(existsSync(join(appSpoof, 'commerce', 'migrations', '0008_consistency_and_hardening.sql')), false,
      `R6-5 ${label}: must not write 0008 on SHA-256 mismatch`)
  }

  // Case C: Same-version additive install (`--modules image,credit-packs` then `--add a7s` and `--add marketing` and `--add credit-packs`)
  // MUST preserve CommerceNavigation and pass exact SHA-256 pairing cleanly!
  const appC = join(work, 'same-version-c')
  const firstOut = JSON.parse(execFileSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appC, '--modules', 'image,credit-packs',
  ], { encoding: 'utf8' }))
  assert.equal(firstOut.commerce?.homeNavigation, true)
  const rootBefore = readFileSync(join(appC, 'src', 'routes', '__root.tsx'), 'utf8')
  assert.match(rootBefore, /import \{ CommerceNavigation \} from '\.\.\/commerce\/navigation\.tsx'/)
  assert.match(rootBefore, /<CommerceNavigation \/>/)

  const secondOut = JSON.parse(execFileSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appC, '--add', 'a7s',
  ], { encoding: 'utf8' }))
  assert.equal(secondOut.upgrades, undefined, 'Same-version --add a7s must not rewrite __root.tsx')
  const rootAfter = readFileSync(join(appC, 'src', 'routes', '__root.tsx'), 'utf8')
  assert.equal(rootAfter, rootBefore)
  assert.match(rootAfter, /import \{ CommerceNavigation \} from '\.\.\/commerce\/navigation\.tsx'/)
  assert.match(rootAfter, /<CommerceNavigation \/>/)
  const thirdOut = spawnSync('node', [
    join(root, 'scripts', 'create.mjs'), '--target', appC, '--add', 'marketing,credit-packs', '--plan',
  ], { encoding: 'utf8' })
  assert.equal(thirdOut.status, 0, `Same-version exact SHA-256 billing.ts must pass --add marketing,credit-packs: ${thirdOut.stderr}`)

  // R7-2 offline: Reverse partial upgrades (removed billing.ts + stale 0008, OR replaced new billing.ts + stale 0008)
  // MUST fail both --plan and apply with exit 1 and 0 file writes!
  {
    const baseSame = join(work, 'r7-2-reverse-base')
    execFileSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', baseSame, '--modules', 'image,credit-packs',
    ], { stdio: 'pipe' })

    // Variant 1: remove src/commerce/billing.ts while keeping stale 0008
    const appMissingBilling = join(work, 'r7-2-missing-billing-old-0008')
    cpSync(baseSame, appMissingBilling, { recursive: true })
    rmSync(join(appMissingBilling, 'src', 'commerce', 'billing.ts'))
    writeFileSync(
      join(appMissingBilling, 'commerce', 'migrations', '0008_consistency_and_hardening.sql'),
      '-- stale 4c3f313 0008 snapshot\n',
      'utf8',
    )
    const p1 = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appMissingBilling, '--add', 'credit-packs', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(p1.status, 1, 'R7-2 missing billing + stale 0008: --plan must exit 1')
    const p1Json = JSON.parse(p1.stdout)
    assert.ok(p1Json.conflicts?.some(item => item.path === 'commerce/migrations/0008_consistency_and_hardening.sql' && item.missing.some(m => m.includes('SHA-256'))))
    const a1 = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appMissingBilling, '--add', 'credit-packs',
    ], { encoding: 'utf8' })
    assert.equal(a1.status, 1, 'R7-2 missing billing + stale 0008: apply must exit 1')
    assert.equal(existsSync(join(appMissingBilling, 'src', 'commerce', 'billing.ts')), false, 'R7-2: must write 0 files on triad mismatch')

    // Variant 2: current official billing.ts + stale 0008
    const appNewBillingOld0008 = join(work, 'r7-2-new-billing-old-0008')
    cpSync(baseSame, appNewBillingOld0008, { recursive: true })
    writeFileSync(
      join(appNewBillingOld0008, 'commerce', 'migrations', '0008_consistency_and_hardening.sql'),
      '-- stale 4c3f313 0008 snapshot\n',
      'utf8',
    )
    const p2 = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appNewBillingOld0008, '--add', 'credit-packs', '--plan',
    ], { encoding: 'utf8' })
    assert.equal(p2.status, 1, 'R7-2 new billing + stale 0008: --plan must exit 1')
    const p2Json = JSON.parse(p2.stdout)
    assert.ok(p2Json.conflicts?.some(item => item.path === 'commerce/migrations/0008_consistency_and_hardening.sql' && item.missing.some(m => m.includes('SHA-256'))))
    const a2 = spawnSync('node', [
      join(root, 'scripts', 'create.mjs'), '--target', appNewBillingOld0008, '--add', 'credit-packs',
    ], { encoding: 'utf8' })
    assert.equal(a2.status, 1, 'R7-2 new billing + stale 0008: apply must exit 1')
  }

  // Case D (optional git-history integration): when full git history with 748c0d2 & 4c3f313 is present, verify real archive upgrades & rejections end-to-end.
  const legacyRev = '748c0d225217b0f0e0b2f7d8f03886cf1e9c6556'
  const hasLegacyCommit = spawnSync('git', ['-C', root, 'cat-file', '-e', `${legacyRev}^{commit}`], { stdio: 'ignore' }).status === 0
  if (hasLegacyCommit) {
    const tarFile = join(work, 'legacy-748c0d2.tar')
    const legacySrc = join(work, 'legacy-git-src')
    mkdirSync(legacySrc, { recursive: true })
    const archRes = spawnSync('git', ['-C', root, 'archive', '-o', tarFile, legacyRev], { encoding: 'utf8' })
    assert.equal(archRes.status, 0, archRes.stderr)
    const tarRes = spawnSync('tar', ['-xf', tarFile, '-C', legacySrc], { encoding: 'utf8' })
    assert.equal(tarRes.status, 0, tarRes.stderr)

    const appGit = join(work, 'legacy-git-app')
    execFileSync('node', [join(legacySrc, 'scripts', 'create.mjs'), '--target', appGit, '--modules', 'image'], { stdio: 'pipe' })
    syncUpgradedRuntimeBase(appGit)
    const gitHome = join(appGit, 'src', 'routes', 'index.tsx')
    writeFileSync(gitHome, readFileSync(gitHome, 'utf8') + '\n// git-history-custom-home\n', 'utf8')
    const gitHomeHash = sha256(readFileSync(gitHome))
    execFileSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appGit, '--add', 'marketing,credit-packs'], { stdio: 'pipe' })
    assert.equal(sha256(readFileSync(gitHome)), gitHomeHash)

    // Real 748c0d2 image,credit-packs (after runtime base upgrade) + `--add marketing` alone MUST pass 0/0 and keep original 6 migrations.
    const app748Mkt = join(work, 'legacy-748-mkt-only')
    execFileSync('node', [join(legacySrc, 'scripts', 'create.mjs'), '--target', app748Mkt, '--modules', 'image,credit-packs'], { stdio: 'pipe' })
    syncUpgradedRuntimeBase(app748Mkt)
    const mktPlan = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', app748Mkt, '--add', 'marketing', '--plan'], { encoding: 'utf8' })
    assert.equal(mktPlan.status, 0, mktPlan.stderr)
    const mktApply = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', app748Mkt, '--add', 'marketing'], { encoding: 'utf8' })
    assert.equal(mktApply.status, 0, mktApply.stderr)
    assert.equal(existsSync(join(app748Mkt, 'commerce', 'migrations', '0007_integrity_and_verification.sql')), false)
    assert.equal(existsSync(join(app748Mkt, 'commerce', 'migrations', '0008_consistency_and_hardening.sql')), false)

    // Real 748c0d2 image + R7-3 & R8-3 negatives -> --plan & apply MUST exit 1 with 0 writes;
    // Real 748c0d2 image + R8-4 positives -> --plan & apply MUST exit 0 and install marketing cleanly!
    for (const [label, snippet] of [
      ['semi', '\ntype initAnalytics = () => void; const hooks = new Map<string, initAnalytics>();\nexport { initAnalytics }\n'],
      ['no-semi', '\ntype initAnalytics = () => void; const hooks = new Map<string, initAnalytics>()\nexport { initAnalytics }\n'],
      ['r83-union-as', '\ntype initAnalytics = () => void; const hooks = {} as Record<string, initAnalytics> | undefined;\nexport { initAnalytics }\n'],
      ['r83-angle-assert', '\ntype initAnalytics = () => void; const m = <Map<string, initAnalytics>>new Map();\nexport { initAnalytics }\n'],
      ['r83-optional-call', '\ntype initAnalytics = () => void; const r = hookMap?.<string, initAnalytics>();\nexport { initAnalytics }\n'],
    ]) {
      const app748Neg = join(work, `legacy-748-neg-${label}`)
      execFileSync('node', [join(legacySrc, 'scripts', 'create.mjs'), '--target', app748Neg, '--modules', 'image'], { stdio: 'pipe' })
      syncUpgradedRuntimeBase(app748Neg)
      const analyticsFile = join(app748Neg, 'src', 'analytics.ts')
      writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + snippet, 'utf8')
      const pRun = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', app748Neg, '--add', 'marketing', '--plan'], { encoding: 'utf8' })
      assert.equal(pRun.status, 1, `Real 748c0d2 ${label} --plan must exit 1`)
      const aRun = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', app748Neg, '--add', 'marketing'], { encoding: 'utf8' })
      assert.equal(aRun.status, 1, `Real 748c0d2 ${label} apply must exit 1`)
      assert.equal(existsSync(join(app748Neg, 'src', 'routes', 'pricing.tsx')), false)
    }
    for (const [label, snippet] of [
      ['r84-generic-arrow', '\nconst pair = <K, V>(key: K, value: V) => [key, value], initAnalytics = async (_options?: unknown) => {};\nexport { initAnalytics }\n'],
      ['r84-union-as', '\nconst hooks = {} as Record<string, unknown> | undefined, initAnalytics = async (_options?: unknown) => {};\nexport { initAnalytics }\n'],
      ['r93-dot-default-as', '\nconst lang = { default: "en" }.default as string\nexport async function initAnalytics(_options?: unknown) {}\n'],
      ['r93-dot-default-satisfies', '\nconst lang = { default: "en" }.default satisfies string\nexport async function initAnalytics(_options?: unknown) {}\n'],
      ['r93-dot-async-as', '\nconst enabled = { async: true }.async as boolean\nexport async function initAnalytics(_options?: unknown) {}\n'],
      ['r93-optchain-default-as', '\nconst opt = ({ default: "en" } as { default: string } | undefined)?.default as string\nexport async function initAnalytics(_options?: unknown) {}\n'],
    ]) {
      const app748Pos = join(work, `legacy-748-pos-${label}`)
      execFileSync('node', [join(legacySrc, 'scripts', 'create.mjs'), '--target', app748Pos, '--modules', 'image'], { stdio: 'pipe' })
      syncUpgradedRuntimeBase(app748Pos)
      const analyticsFile = join(app748Pos, 'src', 'analytics.ts')
      writeFileSync(analyticsFile, readFileSync(analyticsFile, 'utf8') + snippet, 'utf8')
      const pRun = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', app748Pos, '--add', 'marketing', '--plan'], { encoding: 'utf8' })
      assert.equal(pRun.status, 0, `Real 748c0d2 ${label} --plan must exit 0: ${pRun.stderr}`)
      const aRun = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', app748Pos, '--add', 'marketing'], { encoding: 'utf8' })
      assert.equal(aRun.status, 0, `Real 748c0d2 ${label} apply must exit 0: ${aRun.stderr}`)
      assert.equal(existsSync(join(app748Pos, 'src', 'routes', 'pricing.tsx')), true)
    }
  }

  // Real v1.1.3 (a4aa4dc) P0-U2 regression: running `create.mjs --add marketing` directly on an un-upgraded
  // v1.1.3 Commerce project MUST fail closed (exit 1, 0 file writes, zero silent overwrites).
  const v113Rev = 'a4aa4dc'
  const hasV113Commit = spawnSync('git', ['-C', root, 'cat-file', '-e', `${v113Rev}^{commit}`], { stdio: 'ignore' }).status === 0
  if (hasV113Commit) {
    const v113Tar = join(work, 'legacy-v113.tar')
    const v113Src = join(work, 'legacy-v113-src')
    mkdirSync(v113Src, { recursive: true })
    assert.equal(spawnSync('git', ['-C', root, 'archive', '-o', v113Tar, v113Rev], { encoding: 'utf8' }).status, 0)
    assert.equal(spawnSync('tar', ['-xf', v113Tar, '-C', v113Src], { encoding: 'utf8' }).status, 0)

    const appV113Comm = join(work, 'real-v113-commerce')
    execFileSync('node', [join(v113Src, 'scripts', 'create.mjs'), '--target', appV113Comm, '--add', 'commerce'], { stdio: 'pipe' })
    const serverBeforeHash = sha256(readFileSync(join(appV113Comm, 'src', 'server.ts')))

    const v113Plan = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appV113Comm, '--add', 'marketing', '--plan'], { encoding: 'utf8' })
    assert.equal(v113Plan.status, 1, 'P0-U2: real v1.1.3 Commerce --add marketing --plan must exit 1')
    const v113PlanJson = JSON.parse(v113Plan.stdout)
    assert.ok(v113PlanJson.conflicts?.some(c => c.path === 'package.json'))
    assert.ok(v113PlanJson.conflicts?.some(c => c.path === 'vite.config.ts'))

    const v113Apply = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appV113Comm, '--add', 'marketing'], { encoding: 'utf8' })
    assert.equal(v113Apply.status, 1, 'P0-U2: real v1.1.3 Commerce --add marketing apply must exit 1')
    assert.equal(existsSync(join(appV113Comm, 'src', 'routes', 'pricing.tsx')), false, 'P0-U2: must write 0 marketing routes')
    assert.equal(existsSync(join(appV113Comm, 'src', 'routes', 'admin', 'route.tsx')), false, 'P0-U2: must write 0 v1.2 admin routes')
    assert.equal(sha256(readFileSync(join(appV113Comm, 'src', 'server.ts'))), serverBeforeHash, 'P0-U2: must not overwrite src/server.ts')
  }

  const r4Rev = '4c3f313'
  const hasR4Commit = spawnSync('git', ['-C', root, 'cat-file', '-e', `${r4Rev}^{commit}`], { stdio: 'ignore' }).status === 0
  if (hasR4Commit) {
    const r4Tar = join(work, 'legacy-4c3f313.tar')
    const r4Src = join(work, 'legacy-4c3f313-src')
    mkdirSync(r4Src, { recursive: true })
    assert.equal(spawnSync('git', ['-C', root, 'archive', '-o', r4Tar, r4Rev], { encoding: 'utf8' }).status, 0)
    assert.equal(spawnSync('tar', ['-xf', r4Tar, '-C', r4Src], { encoding: 'utf8' }).status, 0)

    // Real 4c3f313 R7-2 Scenario 1: remove src/commerce/billing.ts while keeping old 8 migrations -> --plan & apply exit 1, 0 writes.
    const appR4MissingBilling = join(work, 'real-4c3f313-missing-billing')
    execFileSync('node', [join(r4Src, 'scripts', 'create.mjs'), '--target', appR4MissingBilling, '--modules', 'image,credit-packs'], { stdio: 'pipe' })
    rmSync(join(appR4MissingBilling, 'src', 'commerce', 'billing.ts'))
    const r4P1 = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appR4MissingBilling, '--add', 'credit-packs', '--plan'], { encoding: 'utf8' })
    assert.equal(r4P1.status, 1, 'Real 4c3f313 missing billing --plan must exit 1')
    const r4A1 = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appR4MissingBilling, '--add', 'credit-packs'], { encoding: 'utf8' })
    assert.equal(r4A1.status, 1, 'Real 4c3f313 missing billing apply must exit 1')
    assert.equal(existsSync(join(appR4MissingBilling, 'src', 'commerce', 'billing.ts')), false, 'Real 4c3f313 missing billing must write 0 files')

    // Real 4c3f313 R7-2 Scenario 2: replace ONLY src/commerce/billing.ts with current official version, keep old 0008 -> --plan & apply exit 1, 0 writes.
    const appR4NewBilling = join(work, 'real-4c3f313-new-billing-old-0008')
    execFileSync('node', [join(r4Src, 'scripts', 'create.mjs'), '--target', appR4NewBilling, '--modules', 'image,credit-packs'], { stdio: 'pipe' })
    writeFileSync(
      join(appR4NewBilling, 'src', 'commerce', 'billing.ts'),
      readFileSync(join(root, 'modules', 'commerce', 'src', 'commerce', 'billing.ts')),
    )
    const r4P2 = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appR4NewBilling, '--add', 'credit-packs', '--plan'], { encoding: 'utf8' })
    assert.equal(r4P2.status, 1, 'Real 4c3f313 new billing + old 0008 --plan must exit 1')
    const r4A2 = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appR4NewBilling, '--add', 'credit-packs'], { encoding: 'utf8' })
    assert.equal(r4A2.status, 1, 'Real 4c3f313 new billing + old 0008 apply must exit 1')

    // Real 4c3f313 R6-5 regression: remove 0008 while keeping old billing.ts -> --plan & apply exit 1, 0 writes.
    const appR4Missing0008 = join(work, 'real-4c3f313-missing-0008')
    execFileSync('node', [join(r4Src, 'scripts', 'create.mjs'), '--target', appR4Missing0008, '--modules', 'image,credit-packs'], { stdio: 'pipe' })
    rmSync(join(appR4Missing0008, 'commerce', 'migrations', '0008_consistency_and_hardening.sql'))
    const r4P3 = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appR4Missing0008, '--add', 'credit-packs', '--plan'], { encoding: 'utf8' })
    assert.equal(r4P3.status, 1, 'Real 4c3f313 missing 0008 --plan must exit 1')
    const r4A3 = spawnSync('node', [join(root, 'scripts', 'create.mjs'), '--target', appR4Missing0008, '--add', 'credit-packs'], { encoding: 'utf8' })
    assert.equal(r4A3.status, 1, 'Real 4c3f313 missing 0008 apply must exit 1')
    assert.equal(existsSync(join(appR4Missing0008, 'commerce', 'migrations', '0008_consistency_and_hardening.sql')), false)
  }
})

test('redirect flag upgrades only stock Worker configurations and composes with module installs', t => {
  const work = mkdtempSync(join(tmpdir(), 'builder-flags-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const config = 'cloudflare.config.ts'
  const flag = ", 'fetch_redirect_error'"
  const run = (app, ...args) => {
    const result = spawnSync(process.execPath, [join(root, 'scripts/create.mjs'), '--target', app, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return { ...JSON.parse(result.stdout), stderr: result.stderr }
  }
  for (const modules of ['', 'commerce', 'media', 'media,commerce']) {
    const app = join(work, modules || 'base')
    run(app, '--modules', modules)
    const path = join(app, config)
    const current = readFileSync(path, 'utf8')
    const old = current.replace(flag, '')
    writeFileSync(path, old)
    const plan = run(app, '--plan')
    assert.deepEqual(plan.upgrades, [config])
    assert.equal(plan.wouldWrite, 1)
    assert.equal(readFileSync(path, 'utf8'), old)
    assert.equal(run(app).written, 1)
    assert.equal(readFileSync(path, 'utf8'), current)
    const repeat = run(app)
    assert.equal(repeat.written, 0)
    assert.equal(repeat.upgrades, undefined)
    assert.doesNotMatch(repeat.stderr, /fetch_redirect_error/)
  }

  const app = join(work, 'base')
  const path = join(app, config)
  const old = readFileSync(path, 'utf8').replace(flag, '')
  const field = old.match(/compatibilityFlags:\s*\[[^\]]*\],/)?.[0] ?? "compatibilityFlags: ['nodejs_compat'],"
  for (const custom of [
    ...['\r', '\u2028', '\u2029', '\n'].map(eol => old.replace(field, field + ' // note' + eol + ' compatibilityFlags: [],')),
    old.replace(field, "compatibilityFlags: ['nodejs_compat'),"),
    old.replace(field, "compatibilityFlags: ['no_fetch_redirect_error'],"),
    old.replace(field, 'compatibilityFlags: getFlags(),'),
    old.replace(field, "compatibilityFlags: ['nodejs_compat', ...extra],"),
    old.replaceAll('\n', '\r\n'),
    old + '// customized\n',
  ]) {
    writeFileSync(path, custom)
    for (const args of [['--plan'], [], ['--add', 'a7s']]) {
      const result = run(app, ...args)
      assert.match(result.stderr, /Check cloudflare\.config\.ts manually.*fetch_redirect_error/)
      assert.equal(result.upgrades, undefined)
      assert.equal(readFileSync(path, 'utf8'), custom)
    }
  }

  // A customized file can still take the existing entrypoint edit.
  const custom = old + '// customized\n'
  writeFileSync(path, custom)
  const media = custom.replace('./src/server.ts', './src/media/entry.ts')
  const plan = run(app, '--add', 'media', '--plan')
  assert.equal(readFileSync(path, 'utf8'), custom)
  assert.equal(run(app, '--add', 'media').written, plan.wouldWrite)
  assert.equal(readFileSync(path, 'utf8'), media)

  // A stock Media project adding Commerce needs both changes in a single write.
  writeFileSync(path, media.replace('// customized\n', ''))
  const both = readFileSync(join(work, 'media,commerce', config), 'utf8')
  const add = run(app, '--add', 'commerce', '--plan')
  assert.equal(add.upgrades.filter(path => path === config).length, 1)
  assert.equal(run(app, '--add', 'commerce').written, add.wouldWrite)
  assert.equal(readFileSync(path, 'utf8'), both)
  assert.equal(run(app, '--add', 'commerce').written, 0)
})

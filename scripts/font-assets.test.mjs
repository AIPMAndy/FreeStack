import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const templateDir = join(root, 'template')
const fontsDir = join(templateDir, 'src', 'assets', 'fonts')

const EXPECTED_FONTS = [
  {
    "file": "geist-latin.woff2",
    "bytes": 29400,
    "sha256": "19f9c92546aa300c312235e3125af1b81394d8db9a4bc4a425cd5b641d2d54e1"
  },
  {
    "file": "geist-mono-latin.woff2",
    "bytes": 23128,
    "sha256": "684ad5b531f81d43c1e8c7038262d5db7cdc1f68006e04d6c7769efa8d33c8cc"
  },
  {
    "file": "inter-latin.woff2",
    "bytes": 48368,
    "sha256": "7607354f1c7c3affaa83d5efbc70b35528d5f4a9d2976f5537c21a5ffc9caa90"
  },
  {
    "file": "plus-jakarta-latin.woff2",
    "bytes": 27348,
    "sha256": "153fc85b70298beeb1d61a5f723331649e7f23bb77302a66e61cb3e2fbdb5e79"
  },
  {
    "file": "ibm-plex-sans-latin.woff2",
    "bytes": 45712,
    "sha256": "e2291e842cf5af167122a22881a740c7f2dda7716f1e8cd76680264f4a859470"
  },
  {
    "file": "ibm-plex-mono-400-latin.woff2",
    "bytes": 14648,
    "sha256": "7ced53420784c93cecccb7c27237594f0e41e5a7990581565f0aef8eda9e9d2f"
  },
  {
    "file": "ibm-plex-mono-500-latin.woff2",
    "bytes": 14904,
    "sha256": "6e618344335cc436ffd25deba4f4cb5a60ca6c3a4832e67f236ca43922f74eea"
  },
  {
    "file": "newsreader-latin.woff2",
    "bytes": 58084,
    "sha256": "62981321d9a3cc7a61a73792729043703fd6112da86e8ec848bb57f088578757"
  },
  {
    "file": "newsreader-italic-latin.woff2",
    "bytes": 64520,
    "sha256": "48bc8861b9b2ca9300747cad4fd6a3b4ac3028d364df00bd1b72097baa75e509"
  },
  {
    "file": "jetbrains-mono-latin.woff2",
    "bytes": 40404,
    "sha256": "18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e"
  }
]

test('all 10 self-hosted OFL Latin WOFF2 binaries exist offline with exact magic bytes and SHA-256 digests', async () => {
  assert.equal(EXPECTED_FONTS.length, 10)
  for (const item of EXPECTED_FONTS) {
    const buf = await readFile(join(fontsDir, item.file))
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'wOF2', item.file + ' must start with wOF2 magic')
    assert.equal(buf.length, item.bytes, item.file + ' byte length must match')
    assert.equal(createHash('sha256').update(buf).digest('hex'), item.sha256, item.file + ' sha256 must match')
  }
})

test('SIL OFL license texts are shipped alongside every bundled font family', async () => {
  const expectedLicenses = [
    'Geist-OFL.txt',
    'Geist-Mono-OFL.txt',
    'Inter-OFL.txt',
    'Plus-Jakarta-Sans-OFL.txt',
    'IBM-Plex-Sans-OFL.txt',
    'IBM-Plex-Mono-OFL.txt',
    'Newsreader-OFL.txt',
    'JetBrains-Mono-OFL.txt',
  ]
  for (const name of expectedLicenses) {
    const text = await readFile(join(fontsDir, 'LICENSES', name), 'utf8')
    assert.ok(text.includes('SIL Open Font License'), name + ' must contain the SIL OFL license')
    assert.ok(text.length > 3000, name + ' must be complete')
  }
  const notices = await readFile(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  for (const family of ['Geist', 'IBM Plex Sans', 'Plus Jakarta Sans', 'JetBrains Mono', 'Newsreader', 'Inter']) {
    assert.ok(notices.includes(family), 'THIRD_PARTY_NOTICES.md missing ' + family)
  }
})

test('fonts.css declares formal family names matching preset stacks with reachable relative URLs and zero external runtime font links', async () => {
  const fontsCss = await readFile(join(templateDir, 'src', 'styles', 'fonts.css'), 'utf8')
  const blocks = [...fontsCss.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(m => m[1])
  assert.equal(blocks.length, 10)
  const presetsCss = await readFile(join(templateDir, 'src', 'styles', 'presets.css'), 'utf8')
  for (const block of blocks) {
    const family = block.match(/font-family:\s*'([^']+)'/)?.[1]
    assert.ok(family, 'font-family must be declared')
    assert.ok(!family.includes('Variable'), 'family name must not use Fontsource Variable suffix')
    assert.ok(presetsCss.includes(family), family + ' must appear in presets.css font stacks')
    assert.ok(block.includes('font-display: swap'))
    assert.ok(block.includes('unicode-range:'), 'font-face should declare Latin unicode-range')
    const url = block.match(/url\('([^']+)'\)/)?.[1]
    assert.ok(url?.startsWith('../assets/fonts/'), 'font url must be relative to src/assets/fonts')
    const target = join(templateDir, 'src', 'styles', url)
    const data = await readFile(target)
    assert.equal(data.subarray(0, 4).toString('ascii'), 'wOF2')
  }

  // Runtime source must never inject external Google Fonts stylesheet URLs
  const themeFonts = await readFile(join(templateDir, 'src', 'theme-fonts.ts'), 'utf8')
  assert.ok(!themeFonts.includes('fonts.googleapis.com'))
  for (const rel of [
    'src/routes/__root.tsx',
    'src/components/ThemePreviewDock.tsx',
    'src/components/admin/DesignPresetGallery.tsx',
  ]) {
    const src = await readFile(join(templateDir, rel), 'utf8')
    assert.ok(!src.includes('fonts.googleapis.com'), rel + ' must not reference external font CDN')
  }
  const styleCss = await readFile(join(templateDir, 'src', 'style.css'), 'utf8')
  assert.ok(styleCss.includes('@import "./styles/fonts.css";'))
})

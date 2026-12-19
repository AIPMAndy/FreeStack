import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  checkI18nContracts,
  compareCatalogTrees,
  extractExportedLiteral,
} from './check-i18n-contracts.mjs'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))

test('i18n catalogs satisfy exact key symmetry, non-empty strings, array lengths, and placeholders', () => {
  const result = checkI18nContracts(repoRoot)
  assert.deepEqual(result.errors, [], result.errors.slice(0, 20).join('\n'))
  assert.equal(result.ok, true)
  assert.equal(result.groups.length, 5)
})

test('i18n extractor reads real non-empty literal trees (non-vacuous guard)', () => {
  const countLeaves = value => {
    if (typeof value === 'string') return 1
    if (Array.isArray(value)) return value.reduce((sum, item) => sum + countLeaves(item), 0)
    if (value && typeof value === 'object') return Object.values(value).reduce((sum, item) => sum + countLeaves(item), 0)
    return 0
  }
  const studioEn = extractExportedLiteral(`${repoRoot}template/src/i18n/en.ts`, 'en')
  const marketingEn = extractExportedLiteral(`${repoRoot}modules/marketing/src/marketing/locales/en.ts`, 'en')
  const commerceEn = extractExportedLiteral(`${repoRoot}modules/commerce/src/commerce/messages.ts`, 'messages').en
  const adminEn = extractExportedLiteral(`${repoRoot}template/src/admin/ui/i18n.ts`, 'MESSAGES').en
  assert.ok(countLeaves(studioEn) >= 50)
  assert.ok(countLeaves(marketingEn) >= 100)
  assert.ok(countLeaves(commerceEn) >= 50)
  assert.ok(countLeaves(adminEn) >= 100)
})

test('i18n comparator detects missing keys, empty strings, array length drift, and placeholder drift', () => {
  const reference = {
    greeting: 'Hello {name}!',
    items: [{ label: 'First' }, { label: 'Second' }],
  }

  const missingErrors = []
  compareCatalogTrees(reference, { greeting: 'Bonjour {name}' }, '', 'fr', missingErrors)
  assert.ok(missingErrors.some(line => line.includes('missing keys [items]')))

  const emptyErrors = []
  compareCatalogTrees(reference, { greeting: '   ', items: [{ label: 'Un' }, { label: 'Deux' }] }, '', 'fr', emptyErrors)
  assert.ok(emptyErrors.some(line => line.includes('greeting: empty string')))

  const lengthErrors = []
  compareCatalogTrees(reference, { greeting: 'Hi {name}', items: [{ label: 'Only' }] }, '', 'fr', lengthErrors)
  assert.ok(lengthErrors.some(line => line.includes('array length 1 !== en length 2')))

  const placeholderErrors = []
  compareCatalogTrees(reference, { greeting: 'Salut {user}', items: [{ label: 'A' }, { label: 'B' }] }, '', 'fr', placeholderErrors)
  assert.ok(placeholderErrors.some(line => line.includes('placeholder mismatch')))
})

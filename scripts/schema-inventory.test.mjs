import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { SCHEMA_INVENTORY } from './schema-inventory.mjs'

const MIGRATION_DIRS = [
  'modules/commerce/commerce/migrations',
  'template/migrations',
  'template/media/migrations',
  'template/media/owner-migrations',
  'modules/marketing/marketing/migrations',
]

test('scripts/schema-inventory.mjs SCHEMA_INVENTORY matches real SQLite migrations and READMEs', () => {
  const commerceDb = new DatabaseSync(':memory:')
  commerceDb.exec('PRAGMA foreign_keys = ON;')
  for (const file of readdirSync('modules/commerce/commerce/migrations').filter((f) => f.endsWith('.sql')).sort()) {
    commerceDb.exec(readFileSync(join('modules/commerce/commerce/migrations', file), 'utf8'))
  }
  const commerceTables = commerceDb.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).get().n
  const commerceViews = commerceDb.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='view' AND name NOT LIKE 'sqlite_%'",
  ).get().n
  const commerceTriggers = commerceDb.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='trigger'",
  ).get().n
  commerceDb.close()

  const allDb = new DatabaseSync(':memory:')
  allDb.exec('PRAGMA foreign_keys = ON;')
  for (const dir of MIGRATION_DIRS) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      allDb.exec(readFileSync(join(dir, file), 'utf8'))
    }
  }
  const sqlTables = allDb.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).get().n
  assert.deepEqual(allDb.prepare('PRAGMA foreign_key_check').all(), [])
  allDb.close()

  assert.equal(SCHEMA_INVENTORY.commerceTables, commerceTables)
  assert.equal(SCHEMA_INVENTORY.views, commerceViews)
  assert.equal(SCHEMA_INVENTORY.triggers, commerceTriggers)
  assert.equal(SCHEMA_INVENTORY.sqlTables, sqlTables)
  // Plus 1 runtime-created Owner environment marker table (`starter_owner_environment`).
  assert.equal(SCHEMA_INVENTORY.totalTables, sqlTables + 1)

  const readmeEn = readFileSync('README.md', 'utf8')
  const readmeZh = readFileSync('README.zh-CN.md', 'utf8')
  assert.match(readmeEn, new RegExp(`${SCHEMA_INVENTORY.totalTables} distinct D1 tables`))
  assert.match(readmeEn, new RegExp(`${SCHEMA_INVENTORY.commerceTables} tables and ${SCHEMA_INVENTORY.triggers} triggers`))
  assert.match(readmeZh, new RegExp(`${SCHEMA_INVENTORY.totalTables} 种 D1 应用表`))
  assert.match(readmeZh, new RegExp(`${SCHEMA_INVENTORY.commerceTables} 张表、${SCHEMA_INVENTORY.triggers} 个触发器`))
})

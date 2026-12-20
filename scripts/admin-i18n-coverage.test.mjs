import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { ADMIN_SETTING_GROUPS, ADMIN_SETTING_TEST_SPECS } from '../template/src/admin/settings-registry.ts'
import { localizeSettingField, localizeSettingGroupDesc, localizeSettingGroupLabel, localizeTestSpec, SETTING_FIELD_LABEL_ZH } from '../template/src/admin/ui/settings-zh.ts'
import { PERM_ZH_TITLES, permTitle } from '../template/src/admin/ui/perm-zh.ts'
import { resolveAdminBootLocale, readCookieValue } from '../template/src/admin/ui/boot-locale.ts'
import { translateStatus, translateTimelineKind } from '../template/src/admin/ui/labels.ts'

test('all 87 setting field keys, 10 group descriptions, and 7 test specs have complete Chinese localization', () => {
  const fields = ADMIN_SETTING_GROUPS.flatMap(g => g.fields)
  assert.equal(fields.length, 87)
  assert.equal(Object.keys(SETTING_FIELD_LABEL_ZH).length, 87)
  for (const field of fields) {
    const localized = localizeSettingField(field, 'zh')
    assert.match(localized.label, /[\u3400-\u9fff]/, `${field.key} zh label should contain Chinese characters`)
    if (field.description) {
      assert.ok(localized.description && /[\u3400-\u9fff]/.test(localized.description), `${field.key} description should be localized in Chinese`)
    }
    // Brand-name-only labels may keep brand names but all field labels here contain Chinese
  }
  for (const group of ADMIN_SETTING_GROUPS) {
    assert.ok(localizeSettingGroupLabel(group.id, group.label, 'zh'))
    assert.ok(localizeSettingGroupDesc(group.id, group.description, 'zh'))
  }
  assert.equal(ADMIN_SETTING_TEST_SPECS.length, 7)
  for (const spec of ADMIN_SETTING_TEST_SPECS) {
    const localized = localizeTestSpec(spec, 'zh')
    assert.match(localized.title, /[\u3400-\u9fff]/)
    assert.match(localized.description, /[\u3400-\u9fff]/)
    for (const field of localized.fields) {
      assert.match(field.label, /[\u3400-\u9fff]/)
    }
  }
})

test('all 38 built-in RBAC permission codes including * wildcard have Chinese titles', async () => {
  const sql0009 = await readFile('modules/commerce/commerce/migrations/0009_admin_platform.sql', 'utf8')
  const sql0012 = await readFile('modules/commerce/commerce/migrations/0012_disputes_signup_bonus_and_view_as.sql', 'utf8')
  const codes = new Set([...(sql0009 + '\n' + sql0012).matchAll(/\(\s*'(perm_[^']+)',\s*'([^']+)'/g)].map(m => m[2]))
  assert.equal(codes.size, 38)
  for (const code of codes) {
    assert.ok(Object.hasOwn(PERM_ZH_TITLES, code), `missing PERM_ZH_TITLES key for ${code}`)
    assert.ok(permTitle('English', code, 'zh') !== 'English')
  }
})

test('admin boot locale priority, cookie reading, and shared status/timeline translations', () => {
  assert.equal(readCookieValue('a=1; freestack_admin_locale=zh; b=2', 'freestack_admin_locale'), 'zh')
  assert.equal(
    resolveAdminBootLocale({ search: '?lang=en', cookieHeader: 'freestack_admin_locale=zh', defaultLocale: 'zh', acceptLanguage: 'zh-CN' }),
    'en',
    'query ?lang beats cookie and site default',
  )
  assert.equal(
    resolveAdminBootLocale({ cookieHeader: 'freestack_admin_locale=zh', defaultLocale: 'en', acceptLanguage: 'en-US' }),
    'zh',
    'cookie beats site default',
  )
  assert.equal(
    resolveAdminBootLocale({ defaultLocale: 'zh', acceptLanguage: 'en-US,en;q=0.9' }),
    'zh',
    'site defaultLocale beats Accept-Language',
  )
  assert.equal(resolveAdminBootLocale({ acceptLanguage: 'en-US' }), 'en')
  assert.equal(translateStatus('needs_review', 'zh'), '待复核')
  assert.equal(translateTimelineKind('order_paid', 'zh'), '支付成功')
})

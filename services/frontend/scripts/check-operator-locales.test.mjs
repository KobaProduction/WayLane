import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { codeKeys, inspectLocales } from './check-operator-locales.mjs'

test('checks real calls and configuration-driven label keys across operator views, not comments', () => {
  const src = "const menu = {labelKey:'subscriptionsTable.delete'}; options.t('admins.foo'); // t('admins.unused')"
  assert.deepEqual([...codeKeys('src/widgets/admins-table/ui/table.tsx', src)], ['subscriptionsTable.delete', 'admins.foo'])
  assert.deepEqual([...codeKeys('src/shared/ui/toolbar.tsx', src)], ['subscriptionsTable.delete'])
})

test('literal dotted and nested resources resolve, but any absent locale rejects the build', async () => {
  const dictionaries = Object.fromEntries(['ru','en','fa','zh'].map(lng => [lng, {
    'admins.someLabel':'Label', subscriptionsTable: { total: 'Total' },
  }]))
  const keys = ['admins.someLabel','subscriptionsTable.total']
  assert.deepEqual((await inspectLocales(dictionaries, keys)).broken, [])
  delete dictionaries.ru.subscriptionsTable.total
  assert.deepEqual((await inspectLocales(dictionaries, keys)).broken, ['ru: subscriptionsTable.total'])
})

test('administrator role messages are checked even when resolved dynamically', async () => {
  const roleKey = 'adminRoles.limitedBehavior.disconnectUsersWhenDisabled.title'
  const source = `const policy = { label: '${roleKey}' }`
  assert.deepEqual([...codeKeys('src/features/admin-roles/ui/role-policy.tsx', source)], [roleKey])
  const dictionaries = Object.fromEntries(['ru', 'en', 'fa', 'zh'].map(lng => [lng, {
    adminRoles: { limitedBehavior: { disconnectUsersWhenDisabled: { title: 'Suspend subscription VPN access' } } },
  }]))
  delete dictionaries.fa.adminRoles.limitedBehavior.disconnectUsersWhenDisabled.title
  assert.deepEqual((await inspectLocales(dictionaries, [])).broken, ['fa: ' + roleKey])
})

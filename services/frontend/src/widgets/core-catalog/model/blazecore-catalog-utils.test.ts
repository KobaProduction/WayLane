import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hasPermission } from '@/entities/administrator'
import type { AdminDetails } from '@/shared/api/generated'
import { filterSavedDocuments, isSavedBlazeCoreId, savedBlazeCoreEditorUrl, selectSavedDocument } from '@/entities/core-config'

const docs = [
  { id: 'a', name: 'Netherlands', native_summary: { names: ['home-mixed', 'vless-xhttp'] } },
  { id: 'b', name: 'Latvia', native_summary: { names: ['edge-reality'] } },
  { id: 'c', name: 'Russia' },
]

test('saved document filter covers name and safe listener labels without changing their order', () => {
  assert.deepEqual(filterSavedDocuments(docs, '  VLESS-XHTTP  '), [docs[0]])
  assert.deepEqual(filterSavedDocuments(docs, 'latVIA'), [docs[1]])
  assert.deepEqual(filterSavedDocuments(docs, 'not-present'), [])
  assert.deepEqual(filterSavedDocuments(docs, ''), docs)
})

test('saved editor direct links preserve engine context when switching documents and returning', () => {
  const before = new URLSearchParams('engine=blazecore&config=old&origin=node')
  const opened = selectSavedDocument(before, 'new')
  assert.equal(opened.toString(), 'engine=blazecore&config=new&origin=node')
  const closed = selectSavedDocument(opened, null)
  assert.equal(closed.toString(), 'engine=blazecore&origin=node')
  assert.equal(before.get('config'), 'old')
})

test('read-only catalog shows safe metadata without navigating into update-protected editor APIs', () => {
  const viewer = { status: 'active', role: { is_owner: false, permissions: {
    cores: { read: true },
  } } } as unknown as AdminDetails
  assert.equal(hasPermission(viewer, 'cores', 'read'), true)
  assert.equal(hasPermission(viewer, 'cores', 'update'), false)

  const catalog = readFileSync('src/widgets/core-catalog/ui/blazecore-saved-catalog.tsx', 'utf8')
  assert.ok(catalog.includes("const canEdit = canRead && hasPermission(admin, 'cores', 'update')"))
  assert.ok(catalog.includes("const modern = item.editor_format === 'json-v1'"))
  assert.ok(catalog.includes('const canOpen = canEdit && modern'))
  assert.ok(catalog.includes('!canOpen && <details'))
  assert.ok(catalog.includes('item.native_summary.names?.map'))
  assert.ok(catalog.includes("const canOpen = canEdit && item.editor_format === 'json-v1'"))
  assert.ok(catalog.includes('{canOpen && <Button'))
  assert.ok(catalog.includes('{canReadNodes && canOpen && <DropdownMenuItem onSelect={onUsage}>'))
  assert.ok(catalog.includes("if (canEdit && created.editor_format === 'json-v1') openSavedConfig(navigate, created.id)"))
  assert.ok(catalog.includes("if (result && canEdit && action.item.editor_format === 'json-v1') openSavedConfig(navigate, result.id)"))
})

test('canonical shared Core editor dispatch accepts only native UUID document IDs', () => {
  assert.equal(isSavedBlazeCoreId('73213a45-2195-457c-adea-deead27c02b4'), true)
  assert.equal(isSavedBlazeCoreId('17'), false)
  assert.equal(isSavedBlazeCoreId('new'), false)
  assert.equal(isSavedBlazeCoreId('73213a45%2fother'), false)
  assert.equal(isSavedBlazeCoreId(undefined), false)
  assert.equal(savedBlazeCoreEditorUrl('73213a45-2195-457c-adea-deead27c02b4'), '/nodes/cores/73213a45-2195-457c-adea-deead27c02b4?engine=blazecore')
  assert.equal(savedBlazeCoreEditorUrl('73213a45-2195-457c-adea-deead27c02b4', 'assignments'), '/nodes/cores/73213a45-2195-457c-adea-deead27c02b4?engine=blazecore&tab=assignments')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { DocumentIdentity, DocumentRowActions, savedCatalogPermissions } from '../ui/blazecore-saved-catalog'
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

function coreOperator(permissions: { read?: boolean; update?: boolean }) {
  return { status: 'active', role: { is_owner: false, permissions: { cores: permissions } } } as unknown as AdminDetails
}

test('read-only catalog shows safe metadata without navigating into update-protected editor APIs', async () => {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: { details: 'Details' } } } })
  const noop = () => {}
  const fixture = {
    id: 'legacy-id', name: 'Safe record', revision: 3, updated_at: '',
    native_summary: { listener_count: 1, names: ['safe-listener'] },
  }
  function render(admin: AdminDetails, editor_format: 'json-v1' | 'unsupported') {
    const rights = savedCatalogPermissions(admin)
    const item = { ...fixture, editor_format }
    const identity = createElement(DocumentIdentity, { item, canEdit: rights.canEdit, onOpen: noop })
    const actions = createElement(DocumentRowActions, { item, ...rights, onOpen: noop, onUsage: noop, onNewDraft: noop, onAction: noop })
    return renderToStaticMarkup(createElement(I18nextProvider, { i18n, children: createElement(Fragment, null, identity, actions) }))
  }

  for (const admin of [coreOperator({ read: true }), coreOperator({ update: true })]) {
    const html = render(admin, 'json-v1')
    assert.match(html, /<details[\s\S]*safe-listener/)
    assert.doesNotMatch(html, /<button\b/)
    assert.doesNotMatch(html, /href=/)
  }

  const editor = coreOperator({ read: true, update: true })
  const modern = render(editor, 'json-v1')
  assert.match(modern, /<button[^>]*>Safe record<\/button>/)
  assert.match(modern, /<button[^>]*>Открыть редактор<\/button>/)
  assert.doesNotMatch(modern, /<details\b/)

  const legacy = render(editor, 'unsupported')
  assert.match(legacy, /<details[\s\S]*safe-listener/)
  assert.doesNotMatch(legacy, /<button[^>]*>Safe record<\/button>/)
  assert.doesNotMatch(legacy, /Открыть редактор/)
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

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterSavedDocuments, selectSavedDocument } from './blazecore-catalog-utils'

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

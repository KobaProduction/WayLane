import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { canReplaceBlazeDraft, isDocumentRevisionMismatch } from '../revision-conflict'

test('revision fencing is distinct from other backend conflicts', () => {
  const mismatch = { status: 409, data: { detail: { code: 'document_revision_conflict' } } }
  assert.equal(isDocumentRevisionMismatch(mismatch), true)
  assert.equal(isDocumentRevisionMismatch({ ...mismatch, status: 422 }), false)
  assert.equal(isDocumentRevisionMismatch({ ...mismatch, data: { detail: 'Dependent core uses this block' } }), false)
})

test('old, unrelated or legacy documents cannot replace a preserved Blaze draft', () => {
  const previous = { id: 'one', revision: 3 }
  const next = { id: previous.id, revision: 4, editor_format: 'json-v1' }
  assert.equal(canReplaceBlazeDraft(previous, next), true)
  assert.equal(canReplaceBlazeDraft(previous, { ...next, revision: 3 }), false)
  assert.equal(canReplaceBlazeDraft(previous, { ...next, revision: Infinity }), false)
  assert.equal(canReplaceBlazeDraft(previous, { ...next, editor_format: 'unsupported' }), false)
  assert.equal(canReplaceBlazeDraft(previous, { ...next, id: 'two' }), false)
})

test('conflict recovery and explicit discard are translated', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const { coreEditor } = JSON.parse(readFileSync('public/statics/locales/' + language + '.json', 'utf8'))
    for (const key of ['reloadConflict', 'reloadConflictConfirm', 'reloadConflictFailed']) {
      assert.ok(coreEditor.blaze[key]?.trim(), language + ': ' + key)
    }
  }
})

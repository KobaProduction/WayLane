import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSeconds, readRuntimeControls } from './runtime-controls'
import { EMPTY_BLAZE_DOCUMENT_CHANGES, blazeEditorDocumentPayload, stageBlazeEntry } from '../../lib/blaze-document-draft'

const controls = { reload_grace: { mode: 'explicit', seconds: 0 }, certificate_names: ['synthetic-public'], other_certificates: 0 }

test('scalar permits exactly integer seconds 0 to 86400', () => {
  for (const n of ['0', '1', '300', '86400']) assert.equal(parseSeconds(n), Number(n))
  for (const s of ['', ' ', '00', ' 3', '3.2', '-1', '+1', '1e2', '86401']) assert.equal(parseSeconds(s), undefined)
})

test('no UI metadata from malformed, stale, untrusted or unmatched snapshots', () => {
  const valid = { revision: 3, controls }
  assert.deepEqual(readRuntimeControls(valid, 3), controls)
  assert.equal(readRuntimeControls(valid, 4), null)
  for (const reload_grace of [null, { mode: 'default', seconds: 0 }, { mode: 'explicit', seconds: 86401 }]) {
    assert.equal(readRuntimeControls({ ...valid, controls: { ...controls, reload_grace } }, 3), null)
  }
  for (const certificate_names of [['-----BEGIN PRIVATE KEY-----'], {}, [false]]) {
    assert.equal(readRuntimeControls({ ...valid, controls: { ...controls, certificate_names } }, 3), null)
  }
  assert.equal(readRuntimeControls({ ...valid, controls: { ...controls, other_certificates: -1 } }, 3), null)
  assert.deepEqual(readRuntimeControls({ ...valid, controls: { ...controls, secret: 'never rendered' } }, 3), controls)
})

test('restaging set then reset retains only the final fenced intent without removing other entries', () => {
  const first = stageBlazeEntry(EMPTY_BLAZE_DOCUMENT_CHANGES, { operation: 'reload_grace', seconds: 0 })
  const other = { operation: 'native_entry_remove', kind: 'listener', name: 'fixture' } as const
  const mixed = stageBlazeEntry(first, other)
  const final = stageBlazeEntry(mixed, { operation: 'reload_grace', seconds: null })
  assert.deepEqual(blazeEditorDocumentPayload(5, null, final, null).entry_changes, [other, { operation: 'reload_grace', seconds: null }])
  assert.deepEqual(mixed.entries, [{ operation: 'reload_grace', seconds: 0 }, other])
})

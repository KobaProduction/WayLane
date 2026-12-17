import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getCoreEditorAdapter } from './core-editor-adapters'

test('Xray adapter round-trips the Xray model and preserves unmodeled top-level fields', () => {
  const adapter = getCoreEditorAdapter('xray')
  const config = adapter.serializeDocument(adapter.createEmpty()) as Record<string, unknown>
  config.future_engine_option = { enabled: true, nested: ['preserve', 7] }
  const parsed = adapter.parseDocument(config)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const roundTrip = adapter.serializeDocument(parsed.model) as Record<string, unknown>
  assert.deepEqual(roundTrip.future_engine_option, config.future_engine_option)
  const validation = adapter.validateDocument(parsed.model)
  assert.ok(validation.status === 'valid' || validation.status === 'invalid')
  if (validation.status === 'invalid') assert.ok(validation.issues.length > 0)
})

test('WireGuard adapter round-trips its own draft and keeps unknown native options', () => {
  const adapter = getCoreEditorAdapter('wg')
  const config = adapter.serializeDocument(adapter.createEmpty()) as Record<string, unknown>
  config.future_native_option = { mode: 'preserve' }
  const parsed = adapter.parseDocument(config)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const roundTrip = adapter.serializeDocument(parsed.model) as Record<string, unknown>
  assert.deepEqual(roundTrip.future_native_option, config.future_native_option)
  assert.equal(adapter.validateDocument(parsed.model).status, 'valid')
})

test('BlazeCore adapter preserves protected native entries and delegates admission to Backend', () => {
  const adapter = getCoreEditorAdapter('blazecore')
  const entries = { version: 1, inbounds: { 'reality-edge': {
    protocol: {
      type: 'tls',
      reality_targets: [{
        private_key: { $waylane_protected: 'key-1' },
        dest: { $waylane_protected: 'destination-1' },
        protocol: { type: 'vless', user_id: { $waylane_protected: 'uuid-1' } },
        future_native_option: { keep: true },
      }],
    },
  } } }
  const parsed = adapter.parseDocument(entries)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(adapter.serializeDocument(parsed.model), entries)
  const validation = adapter.validateDocument(parsed.model)
  assert.equal(validation.status, 'backend-required')
  if (validation.status === 'backend-required') assert.deepEqual(validation.document, entries)
})

test('BlazeCore adapter rejects a malformed protected document without coercing it', () => {
  for (const raw of [[], { version: 2 }, { version: 1, inbounds: [] }]) {
    assert.equal(getCoreEditorAdapter('blazecore').parseDocument(raw).ok, false)
  }
  const result = getCoreEditorAdapter('blazecore').parseDocument({ entries: [] })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.issues[0]?.path, '/version')
})

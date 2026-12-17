import { describe, expect, test } from 'bun:test'
import { getCoreEditorAdapter } from '../lib/core-editor-adapters'
import { acceptsXrayDraftFile, containsProtectedProjection, readXrayDraftFile } from './xray-draft-file'

const file = (text: string) => new File([text], 'profile.json', { type: 'application/json' })

describe('Xray import stages only a valid fresh draft', () => {
  test('saved, stale, and dirty document states are excluded', () => {
    const clean = { kind: 'xray' as const, hydrated: true, isNew: true, dirty: false, monacoDirty: false, rawSectionPending: false }
    expect(acceptsXrayDraftFile(clean)).toBe(true)
    for (const patch of [{ isNew: false }, { hydrated: false }, { dirty: true }, { monacoDirty: true }, { rawSectionPending: true }]) {
      expect(acceptsXrayDraftFile({ ...clean, ...patch })).toBe(false)
    }
    expect(acceptsXrayDraftFile({ ...clean, kind: 'wg' })).toBe(false)
  })

  test('accepts same validated native Xray model without rewriting uploaded text', async () => {
    const adapter = getCoreEditorAdapter('xray')
    const config = adapter.serializeDocument(adapter.createEmpty())
    const original = JSON.stringify(config, null, 2)
    expect(await readXrayDraftFile(file(original))).toBe(original)
  })

  test('rejects real decoded markers, not literal words in user data', async () => {
    const adapter = getCoreEditorAdapter('xray')
    const native = adapter.serializeDocument(adapter.createEmpty()) as Record<string, unknown>
    expect(containsProtectedProjection({ note: 'literal $waylane_protected in my notes' })).toBe(false)
    const marked = JSON.stringify({ ...native, extension: [{ $waylane_protected: 'opaque' }] })
      .replace('$waylane_protected', String.fromCharCode(92) + 'u0024waylane_protected')
    expect(containsProtectedProjection(JSON.parse(marked))).toBe(true)
    expect(await readXrayDraftFile(file(marked))).toBeNull()
    const envelope = JSON.stringify({ ...native, format: 'waylane.blazecore.protected.v2' })
    expect(await readXrayDraftFile(file(envelope))).toBeNull()
  })

  test('rejects invalid syntax/shape, protected projection and oversize inputs', async () => {
    for (const text of ['', '[', '[]', '{"inbounds":17}', '{"$waylane_protected":"opaque"}', ' '.repeat(262145)]) {
      expect(await readXrayDraftFile(file(text))).toBeNull()
    }
  })
})

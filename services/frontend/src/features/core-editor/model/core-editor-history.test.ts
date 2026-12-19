import { describe, expect, test } from 'bun:test'
import type { CoreEditorSession } from '../lib/core-editor-session'
import {
  editorHistoryTarget, editorHistoryUrl, historyRestorer, stageEditorHistoryDraft,
  type CoreEditorArchivedDraft,
} from './core-editor-history'

const noop = () => {}
const draft = { name: 'Previous configuration', config: { inbounds: [], outbounds: [] } }
const session = (patch: Partial<CoreEditorSession> = {}): CoreEditorSession => ({
  engine: 'xray', documentId: 29, revision: 6, name: 'Current configuration',
  dirty: false, saving: false, onSave: noop, onDiscard: noop, onCancel: noop,
  openVersion: async () => {}, ...patch,
})

describe('editor history authority', () => {
  test('only explicit saved, revisioned and readable adapter targets are addressable', () => {
    expect(editorHistoryUrl(editorHistoryTarget(session())!)).toBe('/api/cores/history/xray/29')
    expect(editorHistoryTarget({ ...session(), engine: 'wg' } as unknown as CoreEditorSession)).toBeNull()
    expect(editorHistoryTarget(session({ revision: 0 }))).toBeNull()
    expect(editorHistoryTarget(session({ revision: NaN }))).toBeNull()
    expect(editorHistoryTarget(session({ documentId: null }))).toBeNull()
    expect(editorHistoryTarget(session({ documentId: 'new' }))).toBeNull()
    expect(editorHistoryTarget(session({ engine: 'blazecore', documentId: 29 }))).toBeNull()
    const uuid = '550e8400-e29b-41d4-a716-446655440000'
    const blaze = session({ engine: 'blazecore', documentId: uuid.toUpperCase() })
    expect(editorHistoryUrl(editorHistoryTarget(blaze)!)).toBe('/api/cores/history/blazecore/' + uuid)
    expect(editorHistoryTarget(session({ openVersion: undefined }))).toBeNull()
  })

  test('never stage over local edits, new revisions, saving, or unrelated documents', () => {
    const base = editorHistoryTarget(session())!
    const invalid: Partial<CoreEditorSession>[] = [
      { revision: 7 }, { documentId: 30 }, { engine: 'blazecore' }, { dirty: true },
      { saving: true }, { isSaving: () => true }, { navigationDirty: true }, { openVersion: undefined },
    ]
    for (const change of invalid) expect(historyRestorer(base, session(change))).toBeUndefined()
    expect(historyRestorer(base, null)).toBeUndefined()
  })

  test('drops a delayed archive response when the loaded revision changed', async () => {
    let calls = 0
    let current = session({ openVersion: async () => { calls++ } })
    const base = editorHistoryTarget(current)!
    let resolveDraft!: (value: CoreEditorArchivedDraft) => void
    const receipt = new Promise<CoreEditorArchivedDraft>(resolve => { resolveDraft = resolve })
    const staging = stageEditorHistoryDraft(base, 4, () => current, () => receipt)
    current = { ...current, revision: 7 }
    resolveDraft(draft)
    expect(await staging).toBe(false)
    expect(calls).toBe(0)
  })

  test('valid history loads once and only stages the selected archived revision', async () => {
    const received: [number, CoreEditorArchivedDraft][] = []
    const current = session({ openVersion: async (revision, content) => { received.push([revision, content]) } })
    const base = editorHistoryTarget(current)!
    expect(await stageEditorHistoryDraft(base, 4, () => current, async () => draft)).toBe(true)
    expect(received).toEqual([[4, draft]])
  })
})

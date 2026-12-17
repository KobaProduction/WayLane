import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const keys = ['presetsHint', 'presetDescription', 'presetNativeUnsupported', 'presetCatalog']

test('safe BlazeCore preset palette has translated clear runtime limitation in every language', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const locale = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8'))
    for (const key of keys) assert.ok(locale.coreEditor.blaze[key]?.trim(), `${language}:${key}`)
  }
})

test('BlazeCore page links catalog via a safe palette, not a second editor blocker', () => {
  const source = readFileSync('src/features/core-editor/ui/blaze/blazecore-editor-adapter.tsx', 'utf8')
  assert.ok(source.includes('<BlazeCorePresetsSection'))
  assert.ok(source.includes('configId={saved.id} revision={saved.revision} canEdit={canEdit}'))
  assert.ok(!source.includes('<ComposablePresetsPanel'))
})

test('Native preset selector uses revisioned safe binding API, not JSON-secret copy', () => {
  const panel = readFileSync('src/features/core-editor/ui/blaze/blazecore-presets-section.tsx', 'utf8')
  const actions = readFileSync('src/features/core-editor/model/use-blaze-preset-editor.ts', 'utf8')
  const model = readFileSync('src/features/core-editor/model/blaze-preset-workspace.ts', 'utf8')
  assert.ok(panel.includes('useBlazePresetEditor(props)'))
  assert.ok(actions.includes('/preset-bindings'))
  assert.ok(actions.includes('onPreviewBinding(presetAttachInput(selected, state.pin, state.placement, state.targetPointer))'))
  const checkReceipt = actions.indexOf('if (!previewMatchesBinding(state.preview, props.revision, input)) return')
  const stage = actions.indexOf('onStageBinding(input)')
  assert.ok(checkReceipt >= 0 && stage > checkReceipt)
  assert.ok(model.includes('expected_block_revision: candidate.revision'))
  assert.ok(model.includes('preview.core_revision === revision'))
  assert.ok(model.includes('preview.block_revision === input.expected_block_revision'))
  assert.ok(actions.includes("operation: 'preset_binding_detach'"))
  for (const layer of [panel, actions, model]) {
    assert.ok(!layer.includes('expected_revision'))
    assert.ok(!layer.includes('encrypted_document'))
    assert.ok(!layer.includes('private_key'))
  }
})

test('Native preset binding controls have localized strings in four languages', () => {
  for (const language of ['ru', 'en', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
    for (const key of ['presetAttach','presetDetach','presetPreview','presetReason_engine_mismatch',
      'presetReason_unsupported_kind','presetReason_already_bound','presetStale','presetAttachExplanation']) {
      assert.ok(labels[key], `${language}: ${key}`)
    }
  }
})

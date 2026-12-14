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
  const source = readFileSync('src/features/core-editor/routes/blazecore-editor-adapter.tsx', 'utf8')
  assert.ok(source.includes('<BlazeCorePresetsSection'))
  assert.ok(source.includes('configId={saved.id} revision={saved.revision} canEdit={canEdit}'))
  assert.ok(!source.includes('<ComposablePresetsPanel'))
})

test('Native preset selector uses revisioned safe binding API, not JSON-secret copy', () => {
  const source = readFileSync('src/features/core-editor/components/blaze/blazecore-presets-section.tsx', 'utf8')
  assert.ok(source.includes('/preset-bindings'))
  assert.ok(source.includes('onPreviewBinding(input(selected))'))
  assert.ok(source.includes('onStageBinding(input(selected))'))
  assert.ok(source.includes('expected_block_revision'))
  assert.ok(!source.includes('expected_revision'))
  assert.ok(source.includes("operation: 'preset_binding_detach'"))
  assert.ok(!source.includes('encrypted_document'))
  assert.ok(!source.includes('private_key'))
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

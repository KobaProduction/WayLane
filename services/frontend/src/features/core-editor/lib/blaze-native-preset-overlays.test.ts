import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { coreConfigurationDocumentUrl } from '@/entities/core-config'

const readUi = (file: string) => readFileSync(`src/features/core-editor/ui/blaze/${file}`, 'utf8')
const readModel = (file: string) => readFileSync(`src/features/core-editor/model/${file}`, 'utf8')

test('Native overlays use the protected binding API, not unexpanded native JSON', () => {
  const panel = readUi('blazecore-presets-section.tsx')
  const model = readModel('blaze-preset-workspace.ts')
  const actions = readModel('use-blaze-preset-editor.ts')
  assert.ok(panel.includes('useBlazePresetEditor(props)'))
  assert.ok(model.includes('insertion_mode: insertionMode'))
  assert.ok(model.includes('target_pointer: targetPointer.trim()'))
  assert.ok(model.includes('validNativePresetPointer'))
  assert.ok(model.includes('overlay_compatible'))
  assert.ok(model.includes('preview.target_pointer === (input.target_pointer ?? null)'))
  assert.ok(model.includes('matchedSlot'))
  assert.ok(panel.includes('presetChooseField'))
  assert.ok(!panel.includes('manualPointer'))
  assert.ok(actions.includes('/preset-bindings'))
  const documentId = '73213a45-2195-457c-adea-deead27c02b4'
  assert.equal(coreConfigurationDocumentUrl(documentId, 'blazecore', 'presets'),
    '/core-configurations/' + documentId + '?engine=blazecore&tab=presets')
  assert.ok(actions.includes('if (!previewMatchesBinding(state.preview, props.revision, input)) return'))
  for (const layer of [panel, model, actions]) {
    assert.ok(!layer.includes('encrypted_document'))
    assert.ok(!layer.includes('private_key'))
  }
})

test('Native overlay UI provides labels across the four supported locales', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
    for (const key of ['presetPlacement', 'presetPlacementAppend', 'presetPlacementReplace',
      'presetPlacementMerge', 'presetPlacementConcat', 'presetChooseField', 'presetField_reality_private_key',
      'presetPointerEntry', 'presetPointerChoose', 'presetField_reality_short_ids']) {
      assert.ok(labels[key]?.trim(), `${language}: ${key}`)
    }
  }
})

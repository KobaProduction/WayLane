import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { coreConfigurationDocumentUrl } from '@/entities/core-config'

const readUi = (file: string) => readFileSync(`src/features/core-editor/ui/blaze/${file}`, 'utf8')
const readModel = (file: string) => readFileSync(`src/features/core-editor/model/${file}`, 'utf8')

test('Native overlays use the protected binding API, not unexpanded native JSON', () => {
  const panel = readUi('blazecore-presets-section.tsx')
  const native = readUi('blazecore-native-templates-section.tsx')
  const model = readModel('blaze-preset-workspace.ts')
  const actions = readModel('use-blaze-preset-editor.ts')
  const template = readModel('use-blaze-native-template.ts')
  assert.ok(panel.includes('useBlazePresetEditor(props)'))
  assert.ok(model.includes('insertion_mode: insertionMode'))
  assert.ok(model.includes('target_pointer: targetPointer.trim()'))
  assert.ok(model.includes('validNativePresetPointer'))
  assert.ok(model.includes('overlay_compatible'))
  assert.ok(model.includes('preview.target_pointer === (input.target_pointer ?? null)'))
  assert.ok(panel.includes('presetPointerDescription'))
  assert.ok(model.includes('matchedSlot'))
  assert.ok(panel.includes('presetChooseField'))
  assert.ok(panel.includes('manualPointer'))
  assert.ok(actions.includes('/preset-bindings'))
  assert.match(native, /coreConfigurationDocumentUrl\(configId, 'blazecore', 'presets'\)/)
  const documentId = '73213a45-2195-457c-adea-deead27c02b4'
  assert.equal(coreConfigurationDocumentUrl(documentId, 'blazecore', 'presets'),
    '/core-configurations/' + documentId + '?engine=blazecore&tab=presets')
  assert.ok(actions.includes('if (!previewMatchesBinding(state.preview, props.revision, input)) return'))
  assert.ok(template.includes('protectedNativeJsonOutline'))
  assert.ok(native.includes('nativeInspectMode'))
  assert.ok(native.includes('presetNativeOverlayLink'))
  for (const layer of [panel, model, actions]) {
    assert.ok(!layer.includes('encrypted_document'))
    assert.ok(!layer.includes('private_key'))
  }
})

test('Native append and full replacement stage through the shared document instead of direct writes', () => {
  const native = readUi('blazecore-native-templates-section.tsx')
  const template = readModel('use-blaze-native-template.ts')
  const contract = readModel('blaze-native-template-contract.ts')
  const projection = readModel('use-native-projection-files.ts')
  const page = readUi('blazecore-editor-adapter.tsx')
  assert.ok(native.includes('useBlazeNativeTemplate(props)'))
  assert.ok(template.includes("operation: 'native_entries_append'"))
  assert.ok(template.includes("operation: 'native_entry_replace'"))
  assert.ok(template.includes('onStageEntryChange(change)'))
  assert.ok(contract.includes('draftGraph: NativeRoutingGraph | null'))
  for (const layer of [native, template, projection]) {
    assert.ok(!layer.includes("method: 'POST'"))
    assert.ok(!layer.includes("method: 'PUT'"))
  }
  assert.ok(page.includes('stageEntryChange'))
  assert.ok(page.includes('onStageEntryChange={stageEntryChange}'))
  assert.ok(page.includes('disableStaging={protectedJsonDirty || previewing}'))
})

test('Native overlay UI provides labels across the four supported locales', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
    for (const key of ['presetPlacement', 'presetPlacementAppend', 'presetPlacementReplace',
      'presetPlacementMerge', 'presetPlacementConcat', 'presetPointer', 'presetPointerDescription',
      'presetPointerEntry', 'presetPointerChoose', 'presetPointerInvalid', 'presetNativeOverlayLink']) {
      assert.ok(labels[key]?.trim(), `${language}: ${key}`)
    }
  }
})

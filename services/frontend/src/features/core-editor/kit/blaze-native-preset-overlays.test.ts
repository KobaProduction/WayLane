import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(`src/features/core-editor/components/blaze/${file}`, 'utf8')

test('Native overlays use the protected binding API, not unexpanded native JSON', () => {
  const panel = read('blazecore-presets-section.tsx')
  const native = read('blazecore-native-templates-section.tsx')
  assert.ok(panel.includes('insertion_mode: placement'))
  assert.ok(panel.includes('target_pointer: targetPointer.trim()'))
  assert.ok(panel.includes('validNativePresetPointer'))
  assert.ok(panel.includes('overlay_compatible'))
  assert.ok(panel.includes('preview.target_pointer'))
  assert.ok(panel.includes('presetPointerDescription'))
  assert.ok(panel.includes('matchedSlot'))
  assert.ok(panel.includes('presetChooseField'))
  assert.ok(panel.includes('manualPointer'))
  assert.ok(panel.includes('/preset-bindings'))
  assert.ok(native.includes('?tab=presets'))
  assert.ok(native.includes('protectedNativeJsonOutline'))
  assert.ok(native.includes('nativeInspectMode'))
  assert.ok(native.includes('presetNativeOverlayLink'))
  assert.ok(!panel.includes('encrypted_document'))
  assert.ok(!panel.includes('private_key'))
})

test('Native append and full replacement stage through the shared document instead of direct writes', () => {
  const native = read('blazecore-native-templates-section.tsx')
  const page = readFileSync('src/features/core-editor/routes/blazecore-editor-adapter.tsx', 'utf8')
  assert.ok(native.includes("operation: 'native_entries_append'"))
  assert.ok(native.includes("operation: 'native_entry_replace'"))
  assert.ok(native.includes('onStageEntryChange(change)'))
  assert.ok(native.includes('draftGraph: NativeRoutingGraph | null'))
  assert.ok(!native.includes("method: 'POST'"))
  assert.ok(!native.includes("method: 'PUT'"))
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

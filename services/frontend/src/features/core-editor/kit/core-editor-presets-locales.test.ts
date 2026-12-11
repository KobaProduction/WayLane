import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const languages = ['ru', 'en', 'fa', 'zh'] as const
const copy = (language: string) => JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8'))

// The PasarGuard editor is translated in all supported languages, even for
// saved Xray presets that do not return their protected secret after binding.
test('in-editor saved-preset labels and tab descriptions exist in every language', () => {
  const expected = Object.keys(copy('en').coreEditor.presets).sort()
  assert.deepEqual(expected, [
    'attached', 'choosePreset', 'currentBinding', 'noPresets', 'noTargets', 'openCatalog', 'saveDraft', 'saveFirst',
  ])
  for (const language of languages) {
    const editor = copy(language).coreEditor
    assert.equal(typeof editor.section.presets, 'string', language)
    assert.ok(editor.section.presets.trim(), language)
    assert.ok(editor.sectionDesc.presets.trim(), language)
    assert.deepEqual(Object.keys(editor.presets).sort(), expected, language)
    for (const value of Object.values(editor.presets) as string[]) assert.ok(value.trim(), `${language}: empty translation`)
    assert.ok(editor.presets.currentBinding.includes('{{name}}'), `${language}: binding name interpolation required`)
  }
})

test('editor binder uses the same canonical catalogue compatibility and confirmation copy', () => {
  const source = readFileSync('src/features/core-editor/components/xray/xray-preset-bindings-section.tsx', 'utf8')
  const required = ['bindTitle', 'bindConfirm', 'bindingHint', 'bound', 'chooseInbound', 'routing', 'bindDescription', 'bindingTarget']
  for (const language of languages) {
    const labels = copy(language).nodes.presets.workspace
    for (const key of required) assert.ok(labels[key]?.trim(), `${language}: ${key}`)
  }
  assert.ok(source.includes('compatibleCorePresetInbounds(kind, view?.target)'))
  assert.ok(source.includes('coreServerFingerprint(fresh)'))
  assert.ok(source.includes('selectCoreEditorHasActualChanges'))
  assert.ok(source.includes('onClick={() => setConfirm(true)}'))
})

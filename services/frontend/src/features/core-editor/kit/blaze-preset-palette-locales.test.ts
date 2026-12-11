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
  const source = readFileSync('src/features/core-editor/routes/blazecore-document-page.tsx', 'utf8')
  assert.ok(source.includes('<BlazeCorePresetsSection />'))
  assert.ok(!source.includes('<ComposablePresetsPanel'))
})

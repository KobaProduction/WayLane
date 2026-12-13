import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sourceFiles = [
  'src/features/core-editor/routes/blazecore-editor-adapter.tsx',
  'src/features/core-editor/components/blaze/blazecore-inbounds-section.tsx',
  'src/features/core-editor/components/blaze/blazecore-outbounds-section.tsx',
  'src/features/core-editor/components/blaze/blazecore-routing-section.tsx',
  'src/features/core-editor/components/blaze/blazecore-routing-topology.tsx',
  'src/features/core-editor/components/blaze/blazecore-egress-paths.tsx',
  'src/features/core-editor/components/blaze/blazecore-presets-section.tsx',
  'src/features/core-editor/components/blaze/blazecore-native-templates-section.tsx',
  'src/features/core-editor/components/blaze/wireguard-editor.tsx',
  'src/features/core-editor/components/blaze/reality-editor.tsx',
  'src/features/core-editor/components/blaze/reality-target-editor.tsx',
  'src/features/core-editor/components/blaze/xhttp-editor.tsx',
]

test('all static Blaze editor labels resolve across EN/RU/FA/ZH without raw i18n keys', () => {
  const required = new Set<string>()
  for (const filename of sourceFiles) {
    const source = readFileSync(filename, 'utf8')
    for (const match of source.matchAll(/\btr\('([^']+)'/g)) {
      required.add(match[1])
    }
  }
  for (const reason of ['already_bound', 'engine_mismatch', 'unsupported_kind']) {
    required.add(`presetReason_${reason}`)
  }
  for (const lang of ['en', 'ru', 'fa', 'zh']) {
    const locale = JSON.parse(readFileSync(`public/statics/locales/${lang}.json`, 'utf8'))
    for (const key of required) {
      assert.equal(typeof locale.coreEditor?.blaze?.[key], 'string', `${lang}: missing ${key}`)
      assert.ok(locale.coreEditor.blaze[key].trim(), `${lang}: empty ${key}`)
    }
  }
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const readBlaze = (name: string) =>
  readFileSync(`src/features/core-editor/components/blaze/${name}`, 'utf8')

test('Native Anti-DPI editor belongs to Outbounds and uses revisioned protected APIs', () => {
  const outbounds = readBlaze('blazecore-outbounds-section.tsx')
  const editor = readBlaze('blazecore-anti-dpi-section.tsx')
  assert.ok(outbounds.includes('<BlazeCoreAntiDpiSection'))
  assert.ok(outbounds.includes('antiDpiDirty'))
  assert.ok(editor.includes('/anti-dpi'))
  assert.ok(editor.includes('expected_revision: revision'))
  assert.ok(editor.includes('antiDpiAutomatic'))
  assert.ok(editor.includes('overview.automatic.map(item =>'))
  const routing = readBlaze('blazecore-routing-section.tsx')
  assert.ok(routing.includes('routeAntiDpiDescription'))
  assert.ok(routing.includes('routeAntiDpiAuto'))
  assert.ok(editor.includes('antiDpiConfiguredAutomatic'))
  assert.ok(editor.includes("setDeleteTarget({ kind: 'automatic', name: item.inbound })"))
  assert.ok(editor.includes('antiDpiManual'))
  assert.ok(editor.includes('buildManualBinding'))
  assert.ok(editor.includes('parseManualBinding'))
  assert.ok(editor.includes('/direct/${encodeURIComponent(manualEditing)}'))
  assert.ok(editor.includes('profileOptions'))
  assert.ok(editor.includes('autoProfiles.length >= 4'))
  assert.ok(editor.includes('requires_manual_node_apply'))
  assert.ok(!editor.includes('encrypted_native_config'))
  assert.ok(!editor.includes('/api/node-registry/'))
})

test('Anti-DPI settings and source limits are translated in all supported editor locales', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const source = readFileSync(`public/statics/locales/${language}.json`, 'utf8')
    const blaze = (JSON.parse(source) as { coreEditor: { blaze: Record<string, string> } }).coreEditor.blaze
    for (const key of [
      'antiDpiTitle', 'antiDpiDescription', 'antiDpiProfiles', 'antiDpiStrategy',
      'antiDpiOptions', 'antiDpiManual', 'antiDpiAutomatic', 'antiDpiProbeTarget',
      'antiDpiAutoCandidates', 'antiDpiFallback', 'antiDpiSaveAutomatic', 'antiDpiApplyWarning',
      'antiDpiConfiguredAutomatic', 'antiDpiEditDirect', 'antiDpiUpdateDirect',
      'antiDpiProtocolRules', 'antiDpiActionPass', 'antiDpiActionReject',
      'antiDpiUnmatched', 'antiDpiManualReadOnly',
      'routeAntiDpiAuto', 'routeAntiDpiTitle', 'routeAntiDpiDescription',
      'antiDpiDeleteDescription', 'antiDpiFailed',
    ]) {
      assert.ok(blaze[key], `${language}: ${key}`)
    }
  }
})

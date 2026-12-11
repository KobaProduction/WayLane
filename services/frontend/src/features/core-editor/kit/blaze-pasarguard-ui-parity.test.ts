import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { nativePresetTargetShortcuts } from './blaze-native-preset-targets'

const readBlaze = (file: string) => readFileSync(`src/features/core-editor/components/blaze/${file}`, 'utf8')

test('Native egress opens a shared group-detail dialog with actions on each path', () => {
  const outbounds = readBlaze('blazecore-outbounds-section.tsx')
  const paths = readBlaze('blazecore-egress-paths.tsx')
  assert.ok(outbounds.includes('<CoreEditorDataTable'))
  assert.ok(outbounds.includes('getRowActions={group =>'))
  assert.ok(outbounds.includes('<Dialog open={!!selectedGroup'))
  assert.ok(outbounds.includes('<DialogContent'))
  assert.ok(outbounds.includes('onRemovePath={canEdit'))
  assert.ok(outbounds.includes('onChangeEndpoint={canEdit'))
  assert.ok(paths.includes('onRemovePath(path.member)'))
  assert.ok(paths.includes('group.default === path.member'))
  assert.ok(!outbounds.includes('selectedGroup.paths.map(path =>'))
})

test('Native protected preset picker follows compact PasarGuard selectors', () => {
  const presets = readBlaze('blazecore-presets-section.tsx')
  assert.ok(presets.includes('aria-pressed={placement === mode}'))
  assert.ok(presets.includes("(['append', 'replace', 'merge', 'concat'] as const)"))
  assert.ok(presets.includes('compatibleCandidates.map(candidate => <SelectItem'))
  assert.ok(presets.includes('nativePresetTargetShortcuts(selectedTarget, placement)'))
  assert.ok(presets.includes('target_pointer: targetPointer.trim()'))
  assert.ok(!presets.includes('<CoreEditorDataTable'))
  assert.ok(!presets.includes('encrypted_document'))
})

test('Native routing prioritizes the PasarGuard rule table and exposes topology on demand', () => {
  const routing = readBlaze('blazecore-routing-section.tsx')
  const page = readFileSync('src/features/core-editor/routes/blazecore-document-page.tsx', 'utf8')
  assert.ok(routing.includes('<CoreEditorDataTable'))
  assert.ok(routing.includes('aria-expanded={showTopology}'))
  assert.ok(routing.includes('showTopology && <div'))
  assert.ok(routing.includes('onNavigateOutbounds'))
  assert.ok(!routing.includes('graph.groups.map(group => <div'))
  assert.ok(page.includes("onNavigateOutbounds={() => selectTab('outbounds')}"))
})

test('JSON Pointer shortcuts suggest only schema paths, never secret values', () => {
  const listener = { index: 0, name: 'local-inbound', kind: 'listener' }
  const pem = { index: 4, name: 'identity', kind: 'pem' }
  const egress = { index: 3, name: 'exit', kind: 'egress' }
  assert.deepEqual(nativePresetTargetShortcuts(listener, 'replace'), [
    { pointer: '/0/protocol/password', labelKey: 'presetShortcutPassword' },
  ])
  assert.deepEqual(nativePresetTargetShortcuts(listener, 'merge'), [
    { pointer: '/0/protocol', labelKey: 'presetShortcutProtocol' },
  ])
  assert.deepEqual(nativePresetTargetShortcuts(listener, 'concat'), [
    { pointer: '/0/rules', labelKey: 'presetShortcutRules' },
  ])
  assert.deepEqual(nativePresetTargetShortcuts(pem, 'replace'), [
    { pointer: '/4/data', labelKey: 'presetShortcutPem' },
  ])
  assert.deepEqual(nativePresetTargetShortcuts(egress, 'concat'), [
    { pointer: '/3/client_chains', labelKey: 'presetShortcutPaths' },
  ])
  assert.deepEqual(nativePresetTargetShortcuts(egress, 'append'), [])
  assert.deepEqual(nativePresetTargetShortcuts(undefined, 'replace'), [])
})

test('New group and preset actions are translated in all supported locales', () => {
  const required = ['outboundDetailsTitle', 'presetChooseBlock', 'presetNoCompatible',
    'presetShortcutTitle', 'presetShortcutPem', 'presetShortcutPassword',
    'presetShortcutProtocol', 'presetShortcutRules', 'presetShortcutPaths', 'presetShortcutWarning',
    'routeShowTopology', 'routeHideTopology', 'routeManageOutbounds']
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const translations = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
    for (const key of required) assert.ok(translations[key]?.trim(), `${language}: ${key}`)
  }
})

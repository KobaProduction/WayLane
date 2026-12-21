import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sourceFiles = [
  'src/features/core-editor/ui/blaze/blazecore-editor-adapter.tsx',
  'src/features/core-editor/model/blaze/use-blaze-editor-state.ts',
  'src/features/apply-core-profile/ui/assignment-plan-dialog.tsx',
  'src/features/apply-core-profile/ui/assignment-plan-card.tsx',
  'src/widgets/core-assignment-panel/ui/core-assignment-panel.tsx',
  'src/features/core-editor/ui/blaze/blazecore-inbounds-section.tsx',
  'src/features/core-editor/ui/blaze/blazecore-outbounds-section.tsx',
  'src/features/core-editor/ui/blaze/blazecore-routing-section.tsx',
  'src/features/core-editor/ui/blaze/blazecore-routing-topology.tsx',
  'src/features/core-editor/ui/blaze/blazecore-egress-paths.tsx',
  'src/features/core-editor/ui/blaze/blazecore-presets-section.tsx',
  'src/features/core-editor/ui/blaze/blaze-preview.tsx',
  'src/features/core-editor/ui/blaze/wireguard-editor.tsx',
  'src/features/core-editor/ui/blaze/reality-editor.tsx',
  'src/features/core-editor/ui/blaze/reality-target-editor.tsx',
  'src/features/core-editor/ui/blaze/xhttp-editor.tsx',
  'src/features/core-editor/ui/blaze/stream-inbound-dialog.tsx',
]

test('all static Blaze editor labels resolve across EN/RU/FA/ZH without raw i18n keys', () => {
  const required = new Set<string>([
    'presetsHint', 'useRealityPreset', 'useFieldPreset', 'useShortIdPreset', 'presetLinkToField',
    'outboundDetailsTitle', 'presetChooseBlock', 'presetNoCompatible', 'presetField_reality_material',
    'presetField_reality_private_key', 'presetField_reality_short_ids', 'routeShowTopology', 'routeHideTopology',
    'routeManageOutbounds', 'presetChooseField', 'presetPlacement', 'presetPlacementAppend', 'presetPlacementReplace',
    'presetPlacementMerge', 'presetPlacementConcat', 'presetPointerEntry', 'presetPointerChoose', 'presetAttach',
    'presetDetach', 'presetPreview', 'presetStale', 'presetAttachExplanation',
    'egressPathTitle', 'egressPathUnknown', 'egressPathDefault', 'egressPathProtected', 'egressPathCount',
    'egressEndpointChange', 'egressEndpointEditTitle', 'egressEndpointWriteOnly', 'egressEndpointSaved',
    'switchReview', 'switchConfirm', 'switchBack', 'switchToXhttp', 'switchToManagedReality',
    'switchToStaticReality', 'switchToStaticTcp', 'switchCredentialsLost',
    'inboundIncomplete', 'inboundTlsRequired', 'realityValidation', 'xhttpValidation', 'noSecurity', 'inboundSwitchNotice', 'inboundRealitySwitchNotice',
    'swapHint', 'patchHint', 'reloadHint', 'unchangedHint', 'restartRequired', 'checkTimeout', 'statusUnknown',
    'savedAssignment', 'assignmentHint', 'chooseSaved', 'openCoreCatalog', 'uncertain', 'runtimeRecovery',
    'stalePlan', 'nodeUnavailable', 'runtimeRejected', 'checkRejected', 'unsupportedRuntime', 'planError',
    'diff_added', 'diff_removed', 'diff_changed', 'nodeApplied', 'applyRevisionQueued',
  ])
  for (const filename of sourceFiles) {
    const source = readFileSync(filename, 'utf8')
    for (const match of source.matchAll(/\btr\('([^']+)'/g)) {
      required.add(match[1])
    }
  }
  for (const kind of ['listener', 'group', 'chain', 'binding', 'publication', 'routing', 'rule_sets']) {
    required.add('dependency_' + kind)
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

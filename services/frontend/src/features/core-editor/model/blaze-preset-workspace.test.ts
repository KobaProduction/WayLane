import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  presetAttachInput, presetPlacementFields, presetTlsTargets, previewMatchesBinding,
  type NativePresetAttachPreview, type NativePresetWorkspace, type PresetCandidate,
} from './blaze-preset-workspace'

const candidate: PresetCandidate = {
  id: 'plain-block', name: 'Plain sample', kind: 'value', engine: 'any', revision: 3,
  compatible: true, reason: null, overlay_compatible: true, overlay_reason: null, value_shape: 'object',
}
const tlsPair: PresetCandidate = { ...candidate, id: 'tls-block', kind: 'tls-pair' }
const wgPeer: PresetCandidate = { ...candidate, id: 'wg-block', engine: 'wg', value_shape: 'string' }
const workspace: NativePresetWorkspace = {
  config_id: 'sample-config', revision: 12, candidates: [candidate, tlsPair, wgPeer], bindings: [],
  targets: [{
    index: 0, name: 'Example listener', kind: 'listener',
    slots: [
      { pointer: '/0/tls', field: 'tls.certificate_pair', shape: 'object', path_name: null, hop_index: null, target_kind: 'tls', target_index: 0 },
      { pointer: '/0/wg-key', field: 'wg.peer_public_key', shape: 'string', path_name: null, hop_index: null, peer_index: 0 },
    ],
  }],
}

test('library blocks are filtered by canonical slot, placement, engine and shape', () => {
  const ids = (mode: 'append' | 'merge' | 'replace', pointer: string) =>
    presetPlacementFields(workspace, mode, pointer).compatibleCandidates.map(block => block.id)
  assert.deepEqual(ids('append', ''), [candidate.id])
  assert.deepEqual(ids('merge', '/0/tls'), [tlsPair.id])
  assert.deepEqual(ids('replace', '/0/tls'), [])
  assert.deepEqual(ids('replace', '/0/wg-key'), [wgPeer.id])
  assert.equal(presetTlsTargets(workspace, '').tlsTargetSlot?.pointer, '/0/tls')
})

test('attach input and receipt match the exact revision and target, with no appendix pointer', () => {
  const input = presetAttachInput(tlsPair, true, 'merge', '  /0/tls ')
  const preview: NativePresetAttachPreview = {
    config_id: 'sample-config', core_revision: 12, block_id: tlsPair.id, block_revision: tlsPair.revision,
    block_name: 'Certificate pair', kind: 'tls-pair', added_entries: [], insertion_mode: 'merge',
    target_pointer: '/0/tls', runtime_state: 'not_queued', requires_manual_node_apply: true,
  }
  assert.equal(previewMatchesBinding(preview, 12, input), true)
  assert.equal(previewMatchesBinding(preview, 13, input), false)
  assert.equal(previewMatchesBinding({ ...preview, target_pointer: '/0/other' }, 12, input), false)
  assert.equal(previewMatchesBinding({ ...preview, block_revision: 99 }, 12, input), false)
  assert.deepEqual(presetAttachInput(candidate, false, 'append', '/0/tls'), {
    operation: 'preset_binding_attach', block_id: candidate.id, expected_block_revision: 3, pin: false, insertion_mode: 'append',
  })
})

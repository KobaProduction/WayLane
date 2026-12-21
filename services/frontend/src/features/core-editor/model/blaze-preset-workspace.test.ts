import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  presetAttachInput, presetPlacementFields, presetTlsTargets, stagePreviewedBinding,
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

test('only an authorized matching preview can stage the attachment', async () => {
  const input = presetAttachInput(tlsPair, true, 'merge', '  /0/tls ')
  const preview: NativePresetAttachPreview = {
    config_id: 'sample-config', core_revision: 12, block_id: tlsPair.id, block_revision: tlsPair.revision,
    block_name: 'Certificate pair', kind: 'tls-pair', added_entries: [], insertion_mode: 'merge',
    target_pointer: '/0/tls', runtime_state: 'not_queued', requires_manual_node_apply: true,
  }
  const receipt = { ...preview, pin: true }
  const doc = { configId: 'sample-config', revision: 12, canEdit: true }
  const calls: unknown[] = []
  const stage = async (value: unknown) => { calls.push(value); return true }
  for (const invalid of [null, { ...receipt, core_revision: 13 }, { ...receipt, target_pointer: '/0/other' },
    { ...receipt, block_revision: 99 }, { ...receipt, config_id: 'other' }, { ...receipt, pin: false }]) {
    assert.equal(await stagePreviewedBinding(doc, invalid, input, stage), false)
  }
  assert.equal(await stagePreviewedBinding({ ...doc, canEdit: false }, receipt, input, stage), false)
  assert.deepEqual(calls, [])
  assert.equal(await stagePreviewedBinding(doc, receipt, input, stage), true)
  assert.deepEqual(calls, [input])
  assert.deepEqual(presetAttachInput(candidate, false, 'append', '/0/tls'), {
    operation: 'preset_binding_attach', block_id: candidate.id, expected_block_revision: 3, pin: false, insertion_mode: 'append',
  })
})

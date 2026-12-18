import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasXrayGeneration, nodeXrayCommandBody, nodeXrayInboundUserReplacement } from './node-xray-runtime-command'

test('existing reconfigure sends exactly the generation captured by the caller', () => {
  const draft = Object.freeze({ action: 'reconfigure' as const, version: ' 26.10.21 ', region: ' test-region ', config: '{ "inbounds": [] }', generation: 7 })
  assert.deepEqual(nodeXrayCommandBody(draft), {
    action: 'reconfigure', image_version: '26.10.21', region: 'test-region', expected_generation: 7, config: { inbounds: [] },
  })
  assert.equal(draft.generation, 7)
})

test('existing version-only commands do not inspect an unrelated draft and empty region stays null', () => {
  for (const action of ['restart', 'stop'] as const) {
    assert.deepEqual(nodeXrayCommandBody({ action, version: '26.10.21', region: ' ', config: 'not JSON', generation: 9 }), {
      action, image_version: '26.10.21', region: null,
    })
  }
  assert.deepEqual(nodeXrayCommandBody({ action: 'update', version: '26.10.21', region: '', config: '  ' }), {
    action: 'update', image_version: '26.10.21', region: null,
  })
})

test('existing reconfigure rejects missing generation before parsing the document', () => {
  const draft = { action: 'reconfigure' as const, version: '', region: '', config: 'not JSON' }
  assert.equal(hasXrayGeneration(undefined), false)
  assert.equal(hasXrayGeneration(0), false)
  assert.throws(() => nodeXrayCommandBody(draft), /Xray/)
  assert.throws(() => nodeXrayCommandBody({ ...draft, generation: 0 }), /Xray/)
  assert.throws(() => nodeXrayCommandBody({ ...draft, generation: 1, config: '[]' }), /JSON/)
})

test('inbound user replacement preserves tag and generation validation order and payload', () => {
  assert.deepEqual(nodeXrayInboundUserReplacement(' fixture / local ', '[{"name":"synthetic"}]', 11), {
    inboundTag: 'fixture / local', body: { expected_generation: 11, users: [{ name: 'synthetic' }] },
  })
  assert.throws(() => nodeXrayInboundUserReplacement('', 'not JSON', undefined), /Xray/)
  assert.throws(() => nodeXrayInboundUserReplacement('', '[[]]', 11), /JSON/)
  assert.throws(() => nodeXrayInboundUserReplacement('', '[]', 11), /tag/)
})


test('ordinary Xray operations omit the version override so the Node preserves its exact installed version', () => {
  for (const action of ['deploy', 'restart', 'stop', 'reconfigure'] as const) {
    const body = nodeXrayCommandBody({ action, region: '', config: '{"inbounds":[],"outbounds":[]}', generation: 3 })
    assert.equal('image_version' in body, false)
  }
})

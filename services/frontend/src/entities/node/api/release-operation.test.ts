import { expect, test } from 'bun:test'
import { decodeNodeReleaseSnapshot, nodeOperationRequestBody } from './release-operation'
import { nodeOperationCanConfirm, prepareNodeOperation } from '../model/node-lifecycle-operation'

const id = 'a4e712f6-072f-4c88-bd18-de30196adf00'
const pinned = 'example.invalid/fixture/node@sha256:' + '1'.repeat(64)

test('release snapshots must belong to the requested Node and carry a known, exact generation', () => {
  expect(decodeNodeReleaseSnapshot(id, { node_uuid: id, generation: 0, status: 'idle' }).progress).toBeNull()
  for (const malformed of [
    { node_uuid: 'another-node', generation: 3, status: 'idle' },
    { node_uuid: id, generation: null, status: 'idle' },
    { node_uuid: id, generation: 1.5, status: 'idle' },
    { node_uuid: id, generation: -1, status: 'idle' },
    { node_uuid: id, generation: 9_007_199_254_740_992, status: 'idle' },
    { node_uuid: id, generation: 0, status: 'unrecognized' },
  ]) expect(() => decodeNodeReleaseSnapshot(id, malformed)).toThrow()
})

test('update and reconnect use only the confirmed generation; no phantom zero or image for reconnect', () => {
  const observed = decodeNodeReleaseSnapshot(id, { node_uuid: id, generation: 17, status: 'idle' })
  const reconnect = prepareNodeOperation(id, observed, 'reconnect', pinned)!
  const update = prepareNodeOperation(id, observed, 'update', pinned)!
  expect(nodeOperationRequestBody(reconnect)).toEqual({ action: 'reconnect', expected_generation: 17 })
  expect(nodeOperationRequestBody(update)).toEqual({ action: 'update', expected_generation: 17, image: pinned })
  expect(prepareNodeOperation(id, undefined, 'reconnect', '')).toBeNull()
  expect(prepareNodeOperation('another-node', observed, 'reconnect', '')).toBeNull()
  expect(prepareNodeOperation(id, { ...observed, generation: NaN }, 'reconnect', '')).toBeNull()
  expect(nodeOperationCanConfirm(reconnect, observed)).toBe(true)
  expect(nodeOperationCanConfirm(reconnect, { ...observed, generation: 18 })).toBe(false)
  expect(nodeOperationCanConfirm(reconnect, { ...observed, status: 'running' })).toBe(false)
})

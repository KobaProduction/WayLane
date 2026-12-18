import { expect, test } from 'bun:test'
import type { NodeReleaseOperation } from '@/entities/node'
import { createReleaseWorkflow, displayReleaseObservations, type ReleaseAccess } from './release-workflow'

const uuid = 'a4e712f6-072f-4c88-bd18-de30196adf00'
const access: ReleaseAccess = {
  node: { node_uuid: uuid, status: 'approved', capabilities: ['node.reconnect.v1'] },
  update: false,
  reconnect: true,
}
const idle: NodeReleaseOperation = {
  node_uuid: uuid, generation: 18, status: 'idle', operation_id: null, action: null, image: null,
  previous_image: null, phase: null, progress: null, error_code: null, updated_at: null,
}

function scopedReconnect(observation = idle) {
  const send = createReleaseWorkflow()
  send({ type: 'target', uuid })
  send({ type: 'observed', value: observation })
  return send
}

const reconnect = { type: 'request', uuid, action: 'reconnect', image: '', access } as const

test('reconnect cannot claim update, a different node, removed rights or an unnegotiated capability', () => {
  const send = scopedReconnect()
  expect(send({ ...reconnect, action: 'update', image: 'pinned-fixture' }).after.confirmation).toBeNull()
  expect(send({ ...reconnect, uuid: 'other' }).after.confirmation).toBeNull()
  expect(send({ ...reconnect, access: { ...access, node: { ...access.node!, capabilities: [] } } }).after.confirmation).toBeNull()
  expect(send(reconnect).after.confirmation?.expectedGeneration).toBe(18)
  expect(send({ type: 'confirm', access: { ...access, reconnect: false } }).after.submission).toBeNull()
})

test('changed or unavailable reads prevent submitting a previously confirmed generation', () => {
  const send = scopedReconnect()
  send(reconnect)
  send({ type: 'observed', value: { ...idle, generation: 19 } })
  expect(send({ type: 'confirm', access }).after.submission).toBeNull()
  send(reconnect)
  send({ type: 'unavailable', uuid })
  // A stale successful response must not reintroduce an available generation.
  send({ type: 'observed', value: idle })
  expect(send({ type: 'confirm', access }).after.submission).toBeNull()
})

test('one synchronous claim can send; only its own next-generation receipt becomes visible', () => {
  const send = scopedReconnect()
  send(reconnect)
  const claim = send({ type: 'confirm', access })
  const intent = claim.after.submission!
  expect(claim.before.submission).toBeNull()
  const repeated = send({ type: 'confirm', access })
  expect(repeated.before).toBe(repeated.after)
  const receipt = { ...idle, generation: 19, action: 'reconnect', status: 'pending', operation_id: 'fixture' } as const
  send({ type: 'accepted', intent, receipt: { ...receipt, node_uuid: 'other' } })
  expect(displayReleaseObservations(send({ type: 'cancel' }).after)[uuid]).toEqual(idle)
  send({ type: 'accepted', intent, receipt })
  send({ type: 'observed', value: idle })
  expect(displayReleaseObservations(send({ type: 'finished', intent }).after)[uuid]).toEqual(receipt)
  expect(send(reconnect).after.confirmation).toBeNull()
})

test('changing the current node clears the old confirmation without sending', () => {
  const send = scopedReconnect()
  send(reconnect)
  send({ type: 'target', uuid: 'other' })
  const result = send({ type: 'confirm', access })
  expect(result.after.confirmation).toBeNull()
  expect(result.after.submission).toBeNull()
})

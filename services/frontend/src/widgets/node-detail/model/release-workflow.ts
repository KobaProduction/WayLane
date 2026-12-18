import {
  nodeOperationCanConfirm, prepareNodeOperation, type NodeOperationAction, type NodeOperationIntent,
  type NodeRegistration, type NodeReleaseOperation,
} from '@/entities/node'
import { preferNewerReleaseObservation } from './release-observation'

export type ReleaseAccess = {
  node?: Pick<NodeRegistration, 'node_uuid' | 'status' | 'capabilities'>
  update: boolean
  reconnect: boolean
}

type Source = { operation: NodeReleaseOperation; available: boolean }
type ReleaseWorkflow = {
  target: string | null
  observed: Record<string, Source | undefined>
  confirmation: NodeOperationIntent | null
  submission: NodeOperationIntent | null
}

type ReleaseEvent =
  | { type: 'target'; uuid: string | null }
  | { type: 'observed'; value: NodeReleaseOperation }
  | { type: 'unavailable'; uuid: string }
  | { type: 'request'; uuid: string; action: NodeOperationAction; image: string; access: ReleaseAccess }
  | { type: 'cancel' }
  | { type: 'confirm'; access: ReleaseAccess }
  | { type: 'accepted'; intent: NodeOperationIntent; receipt: NodeReleaseOperation }
  | { type: 'finished'; intent: NodeOperationIntent }

export const initialReleaseWorkflow: ReleaseWorkflow = {
  target: null, observed: {}, confirmation: null, submission: null,
}

function actionAllowed(access: ReleaseAccess, uuid: string, action: NodeOperationAction) {
  const { node } = access
  if (node?.node_uuid !== uuid || node.status !== 'approved') return false
  return action === 'update'
    ? access.update && node.capabilities.includes('node.release.v1')
    : access.reconnect && node.capabilities.includes('node.reconnect.v1')
}

function availableOperation(state: ReleaseWorkflow, uuid: string) {
  const observed = state.observed[uuid]
  return observed?.available ? observed.operation : undefined
}

function observationReceived(state: ReleaseWorkflow, value: NodeReleaseOperation): ReleaseWorkflow {
  const uuid = value.node_uuid
  const prior = state.observed[uuid]
  const operation = preferNewerReleaseObservation(prior?.operation, value)
  if (operation !== value) return state
  return { ...state, observed: { ...state.observed, [uuid]: { operation, available: true } } }
}

function releaseRequest(state: ReleaseWorkflow, event: Extract<ReleaseEvent, { type: 'request' }>): ReleaseWorkflow {
  const { uuid, action, image, access } = event
  if (state.submission || state.confirmation || state.target !== uuid || !actionAllowed(access, uuid, action)) return state
  const intent = prepareNodeOperation(uuid, availableOperation(state, uuid), action, image)
  return intent ? { ...state, confirmation: intent } : state
}

function releaseConfirmation(state: ReleaseWorkflow, access: ReleaseAccess): ReleaseWorkflow {
  const intent = state.confirmation
  if (!intent || state.submission) return state
  const allowed = state.target === intent.uuid && actionAllowed(access, intent.uuid, intent.action)
  const current = nodeOperationCanConfirm(intent, availableOperation(state, intent.uuid))
  return { ...state, confirmation: null, submission: allowed && current ? intent : null }
}

function unavailableObservation(state: ReleaseWorkflow, uuid: string): ReleaseWorkflow {
  const prior = state.observed[uuid]
  return !prior?.available ? state : { ...state, observed: { ...state.observed, [uuid]: { ...prior, available: false } } }
}

function releaseReceipt(state: ReleaseWorkflow, intent: NodeOperationIntent, receipt: NodeReleaseOperation) {
  const expectedImage = intent.action === 'update' ? intent.image : null
  if (state.submission !== intent || receipt.node_uuid !== intent.uuid || receipt.action !== intent.action ||
      receipt.generation !== intent.expectedGeneration + 1 || receipt.status !== 'pending' ||
      !receipt.operation_id || receipt.image !== expectedImage) return state
  return observationReceived(state, receipt)
}

export function reduceReleaseWorkflow(state: ReleaseWorkflow, event: ReleaseEvent): ReleaseWorkflow {
  switch (event.type) {
    case 'target': return state.target === event.uuid ? state : { ...state, target: event.uuid, confirmation: null }
    case 'observed': return observationReceived(state, event.value)
    case 'unavailable': return unavailableObservation(state, event.uuid)
    case 'request': return releaseRequest(state, event)
    case 'cancel': return state.confirmation ? { ...state, confirmation: null } : state
    case 'confirm': return releaseConfirmation(state, event.access)
    case 'accepted': return releaseReceipt(state, event.intent, event.receipt)
    case 'finished': return state.submission === event.intent ? { ...state, submission: null } : state
  }
}

/** Claims are serialized before asynchronous handlers can send a command. */
export function createReleaseWorkflow() {
  let current = initialReleaseWorkflow
  return (event: ReleaseEvent) => {
    const before = current
    current = reduceReleaseWorkflow(before, event)
    return { before, after: current }
  }
}

export function displayReleaseObservations(state: ReleaseWorkflow) {
  return Object.fromEntries(Object.entries(state.observed).flatMap(([uuid, entry]) =>
    entry?.available ? [[uuid, entry.operation] as const] : [],
  ))
}

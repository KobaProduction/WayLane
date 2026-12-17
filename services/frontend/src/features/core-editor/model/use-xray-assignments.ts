import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getErrorStatus } from '@/shared/lib/error-utils'
import { applySavedXrayRevision, readXrayAssignments, readXrayDeployment } from '../api/xray-assignments'
import {
  blocksXrayDeployment, classifyXrayAcknowledgement, isXrayIntentCurrent, needsXrayObservation, prepareXrayIntent, reconcileXrayDeployment,
  type XrayAssignmentTarget, type XrayAssignmentsInput, type XrayDeployment, type XrayDeployIntent, type XrayDeployStatus,
} from './xray-assignment-contract'

import { clearTerminalPin, pendingScope, readPending, reservePin, type Deployments } from './xray-pending-deployments'

async function sendPinnedDeploy(pin: XrayDeployment): Promise<XrayDeployStatus> {
  try {
    return classifyXrayAcknowledgement(await applySavedXrayRevision(pin), pin.operationId)
  } catch (error) {
    return [400, 401, 403, 404, 409, 422].includes(getErrorStatus(error) ?? 0) ? 'rejected' : 'verifying'
  }
}

function useOperationState(input: XrayAssignmentsInput) {
  const scope = input.canApply && input.actorScope ? pendingScope(input.actorScope, input.coreId) : ''
  const [dialog, setDialog] = useState<XrayDeployIntent | null>(null)
  const [deployments, setDeployments] = useState<Deployments>(() => readPending(scope, input.coreId))
  const [busy, setBusy] = useState<{ kind: 'write' | 'read'; nodeUuid: string } | null>(null)
  const lock = useRef(false)
  async function record(operation: XrayDeployment) {
    await clearTerminalPin(scope, operation)
    setDeployments(current => ({ ...current, [operation.intent.nodeUuid]: operation }))
  }
  function close() { if (!lock.current) setDialog(null) }
  return { scope, dialog, setDialog, deployments, busy, setBusy, lock, record, close }
}

type OperationState = ReturnType<typeof useOperationState>

async function commitXrayIntent(state: OperationState, intent: XrayDeployIntent, refresh: () => void) {
  if (state.lock.current) return
  state.lock.current = true
  state.setBusy({ kind: 'write', nodeUuid: intent.nodeUuid })
  try {
    const pin = await reservePin(state.scope, intent)
    if (pin) {
      await state.record(pin)
      await state.record({ ...pin, status: await sendPinnedDeploy(pin) })
    } else {
      const prior = readPending(state.scope, intent.coreId)[intent.nodeUuid]
      await state.record(prior ?? { intent, operationId: '', status: 'notSent' })
    }
    state.setDialog(null)
    refresh()
  } finally {
    state.lock.current = false
    state.setBusy(null)
  }
}

async function observeXrayIntent(state: OperationState, item: XrayDeployment, refresh: () => void) {
  if (state.lock.current || !needsXrayObservation(item)) return
  const { nodeUuid } = item.intent
  state.lock.current = true
  state.setBusy({ kind: 'read', nodeUuid })
  try {
    const next = reconcileXrayDeployment(item, await readXrayDeployment(item))
    await state.record(next)
    if (!needsXrayObservation(next)) refresh()
  } catch {
    // A failed observation is not a request outcome. Keep the pinned operation available for a read only.
  } finally {
    state.lock.current = false
    state.setBusy(null)
  }
}

export function useXrayAssignments(input: XrayAssignmentsInput) {
  const query = useQuery({ queryKey: ['xray-editor-assignments', input.coreId],
    queryFn: ({ signal }) => readXrayAssignments(input.coreId, signal), retry: false })
  const state = useOperationState(input)
  const rows = query.data?.assignments ?? []
  const refresh = () => { void query.refetch() }
  const candidates = xrayCandidates(query.isSuccess && !query.isFetching, rows, input, state)
  return {
    ...state, query, rows, refresh, ...candidates,
    confirm: () => { if (state.dialog && candidates.canConfirm) return commitXrayIntent(state, state.dialog, refresh) },
    recheck: (item: XrayDeployment) => { if (input.canApply) return observeXrayIntent(state, item, refresh) },
  }
}

function xrayCandidates(ready: boolean, rows: XrayAssignmentTarget[], input: XrayAssignmentsInput, state: OperationState) {
  const targetIntent = (row: XrayAssignmentTarget) =>
    ready && !blocksXrayDeployment(state.deployments[row.node_uuid]) ? prepareXrayIntent(input, row) : null
  const canConfirm = ready && !!state.dialog && !blocksXrayDeployment(state.deployments[state.dialog.nodeUuid]) && isXrayIntentCurrent(state.dialog, input, rows)
  const ask = (row: XrayAssignmentTarget) => {
    const intent = targetIntent(row)
    if (intent && !state.lock.current) state.setDialog(intent)
  }
  return { targetIntent, canConfirm, ask }
}

export type XrayAssignmentsModel = ReturnType<typeof useXrayAssignments>

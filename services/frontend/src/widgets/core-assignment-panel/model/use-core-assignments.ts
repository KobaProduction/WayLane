import { useCallback, useEffect, useRef, useState } from 'react'
import { isUnresolvedAssignment as requiresStatusRead, planAssignment, recheckAssignmentStatus, type AssignmentPlan, type BlazeAssignment, type BlazeTarget } from '@/features/apply-core-profile'
import { $fetch } from '@/shared/api/http'
import { assignmentCatalog, type AssignmentSnapshot } from './assignment-catalog'

export { requiresStatusRead }

export interface CoreAssignmentPanelProps {
  url: string
  saved: { revision: number; name: string }
  canApply: boolean
  navigationDirty: boolean
  savingDocument: boolean
  loading: boolean
  onPendingChange: (pending: boolean) => void
}

type Plans = { url: string; revision: number; items: AssignmentPlan[] }
type RefreshAssignments = () => Promise<void>

function useAssignmentSnapshot(url: string) {
  const [snapshot, setSnapshot] = useState<AssignmentSnapshot>({ items: [] })
  const [assignmentsLoading, setAssignmentsLoading] = useState(true)
  const [assignmentsError, setAssignmentsError] = useState(false)
  const [targetId, setTargetId] = useState('')
  const activeFetch = useRef<AbortController | null>(null)
  const refreshAssignments = useCallback(async () => {
    activeFetch.current?.abort()
    const request = new AbortController()
    activeFetch.current = request
    setAssignmentsLoading(true)
    setAssignmentsError(false)
    setTargetId('')
    setSnapshot({ items: [] })
    await readAssignmentSnapshot(url, request.signal, { setSnapshot, setAssignmentsError, setAssignmentsLoading })
  }, [url])
  useAssignmentSnapshotRefresh(refreshAssignments, activeFetch)
  return { snapshot, assignmentsLoading, assignmentsError, targetId, setTargetId, refreshAssignments }
}

function useAssignmentSnapshotRefresh(refreshAssignments: RefreshAssignments, activeFetch: { current: AbortController | null }) {
  useEffect(() => {
    void refreshAssignments()
    return () => activeFetch.current?.abort()
  }, [refreshAssignments, activeFetch])
}

async function readAssignmentSnapshot(url: string, signal: AbortSignal, setters: {
  setSnapshot: (snapshot: AssignmentSnapshot) => void
  setAssignmentsError: (failed: boolean) => void
  setAssignmentsLoading: (loading: boolean) => void
}) {
  try {
    const result = await $fetch<AssignmentSnapshot>(url + '/assignments', { query: { include_xray: true }, signal, retry: 0 })
    if (!signal.aborted) setters.setSnapshot(result)
  } catch {
    if (!signal.aborted) setters.setAssignmentsError(true)
  } finally {
    if (!signal.aborted) setters.setAssignmentsLoading(false)
  }
}

function collectFollowUp(current: AssignmentPlan[], unresolved: AssignmentPlan[]) {
  const byOperation = new Map(current.map(item => [item.plan.operation_id, item]))
  for (const item of unresolved) {
    if (item.plan.operation_id && requiresStatusRead(item)) byOperation.set(item.plan.operation_id, item)
  }
  return [...byOperation.values()]
}

function useOperationFollowUp({ url, canApply }: CoreAssignmentPanelProps, refreshAssignments: RefreshAssignments) {
  const [followUp, setFollowUp] = useState<AssignmentPlan[]>([])
  const [rechecking, setRechecking] = useState<string | null>(null)
  const reading = useRef(false)
  async function checkStatus(item: AssignmentPlan) {
    if (!canApply || reading.current || !requiresStatusRead(item) || !item.plan.operation_id) return
    reading.current = true
    setRechecking(item.plan.operation_id)
    try {
      const next = await recheckAssignmentStatus(url, item)
      if (next.plan.operation_id !== item.plan.operation_id) return
      setFollowUp(current => current.map(previous => previous === item ? next : previous))
      if (!requiresStatusRead(next)) void refreshAssignments()
    } finally {
      reading.current = false
      setRechecking(null)
    }
  }
  return { followUp, setFollowUp, rechecking, checkStatus }
}

type FollowUp = ReturnType<typeof useOperationFollowUp>
type Snapshot = ReturnType<typeof useAssignmentSnapshot>

function selectableAssignments(data: Snapshot, followUp: AssignmentPlan[], revision: number, selectedNodes: string[]) {
  const catalogue = assignmentCatalog(data.snapshot, revision)
  const { assignments, targets, blocked } = catalogue
  const awaitingByNode = new Set(followUp.filter(requiresStatusRead).map(item => item.target.node_uuid))
  const availableTargets = catalogue.availableTargets.filter(item => !awaitingByNode.has(item.node_uuid))
  const eligible = catalogue.eligible.filter(item => !awaitingByNode.has(item.node_uuid))
  return {
    assignments, targets, blocked, availableTargets, eligible,
    assignedXray: catalogue.assignedXray, availableXray: catalogue.availableXray,
    matchesTarget: (item: BlazeAssignment) => !awaitingByNode.has(item.node_uuid) && catalogue.matchesTarget(item),
    targetIsCurrent: catalogue.matchesTarget,
    selectedTarget: availableTargets.find(target => target.node_uuid === data.targetId),
    selected: eligible.filter(item => selectedNodes.includes(item.node_uuid)),
  }
}

function usePlanRequest(props: CoreAssignmentPanelProps, data: Snapshot, followUp: FollowUp) {
  const [plans, setPlans] = useState<Plans | null>(null)
  const [applying, setApplying] = useState(false)
  const preparingPlan = useRef(false)
  const { onPendingChange } = props
  useEffect(() => () => onPendingChange(false), [onPendingChange])
  const request = (items: BlazeTarget[]) => requestPlans(props, items, { setApplying, setPlans })
  const applyRevision = (...items: BlazeTarget[]) => prepareAssignmentPlans({
    props, data, followUp, items, preparingPlan, request,
  })
  return { plans, applying, applyRevision, setPlans }
}

function canPreparePlans(props: CoreAssignmentPanelProps, data: Snapshot, preparing: boolean, items: BlazeTarget[], followUp: AssignmentPlan[]) {
  const { canApply, navigationDirty, savingDocument, loading } = props
  if (!canApply || navigationDirty || savingDocument || preparing || loading || data.assignmentsLoading || !items.length) return false
  const blocked = new Set(followUp.filter(requiresStatusRead).map(item => item.target.node_uuid))
  return !items.some(item => blocked.has(item.node_uuid))
}

async function prepareAssignmentPlans({ props, data, followUp, items, preparingPlan, request }: {
  props: CoreAssignmentPanelProps
  data: Snapshot
  followUp: FollowUp
  items: BlazeTarget[]
  preparingPlan: { current: boolean }
  request: (items: BlazeTarget[]) => Promise<void>
}) {
  if (!canPreparePlans(props, data, preparingPlan.current, items, followUp.followUp)) return
  followUp.setFollowUp(current => current.filter(entry => !items.some(item => item.node_uuid === entry.target.node_uuid)))
  preparingPlan.current = true
  try {
    await request(items)
  } finally {
    preparingPlan.current = false
  }
}

async function requestPlans({ url, saved, onPendingChange }: CoreAssignmentPanelProps, items: BlazeTarget[], setters: {
  setApplying: (loading: boolean) => void
  setPlans: (plans: Plans) => void
}) {
  setters.setApplying(true)
  onPendingChange(true)
  try {
    const result = await Promise.all(items.map(item => planAssignment(url, saved.revision, item)))
    setters.setPlans({ url, revision: saved.revision, items: result })
  } catch {
    onPendingChange(false)
  } finally {
    setters.setApplying(false)
  }
}

export function useCoreAssignments(props: CoreAssignmentPanelProps) {
  const data = useAssignmentSnapshot(props.url)
  const followUp = useOperationFollowUp(props, data.refreshAssignments)
  const { plans, applying, applyRevision, setPlans } = usePlanRequest(props, data, followUp)
  const [selectedNodes, setSelectedNodes] = useState<string[]>([])
  const catalogue = selectableAssignments(data, followUp.followUp, props.saved.revision, selectedNodes)
  function closePlan(_submitted: boolean, unresolved: AssignmentPlan[] = []) {
    followUp.setFollowUp(current => collectFollowUp(current, unresolved))
    props.onPendingChange(false)
    setPlans(null)
    setSelectedNodes([])
    void data.refreshAssignments()
  }
  return {
    ...data, ...catalogue, followUp: followUp.followUp, rechecking: followUp.rechecking, checkStatus: followUp.checkStatus,
    applying, plans, applyRevision, closePlan, selectedNodes, setSelectedNodes,
  }
}

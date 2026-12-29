import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { xrayAssignmentLink, type XrayAssignment, type XrayInventory } from '../model/assignment-catalog'
import { Button } from '@/shared/ui/button'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { AssignmentPlanDialog, assignmentError, assignmentRequest } from '@/features/apply-core-profile'
import { requiresStatusRead, useCoreAssignments, type CoreAssignmentPanelProps } from '../model/use-core-assignments'
import type { AssignmentPlan, BlazeAssignment } from '@/features/apply-core-profile'

type Translate = (key: string, values?: Record<string, string | number>) => string
type AssignmentModel = ReturnType<typeof useCoreAssignments>

function followUpLabel({ target, plan }: AssignmentPlan) {
  switch (plan.status) {
    case 'applied': return target.restore ? 'nodeRestored' : 'nodeApplied'
    case 'queued': return 'waitingForNode'
    case 'verifying': return 'checkingReceipt'
    default: return assignmentError(plan.error_code)
  }
}

function FollowUpStatus({ model, item, canApply, tr }: { model: AssignmentModel; item: AssignmentPlan; canApply: boolean; tr: Translate }) {
  const { target, plan } = item
  const { rechecking, applying, checkStatus } = model
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
      <p role="status"><bdi>{target.display_name}</bdi> · {tr(followUpLabel(item))}</p>
      {item.appliedRuntime && <span className="text-xs text-muted-foreground">
        {tr('confirmedRuntime')} <bdi dir="ltr"><CompactIdentifier value={item.appliedRuntime.epoch} /> / {item.appliedRuntime.generation}</bdi>
      </span>}
      {canApply && requiresStatusRead(item) && <Button type="button" size="sm" variant="outline"
        disabled={!!rechecking || applying} onClick={() => void checkStatus(item)}>
        {tr(rechecking === plan.operation_id ? 'recheckingStatus' : 'recheckStatus')}
      </Button>}
    </div>
  )
}

type AssignmentPanelPart = { model: AssignmentModel; props: CoreAssignmentPanelProps; tr: Translate }

function TargetPicker({ model, props }: AssignmentPanelPart) {
  const { t } = useTranslation()
  const { saved, navigationDirty, savingDocument, loading } = props
  const { applying, availableTargets, selectedTarget, targetId, setTargetId, applyRevision, availableXray, snapshot } = model
  const xray = availableXray.find(node => node.node_uuid === targetId)
  const link = xray && snapshot.xray && xrayAssignmentLink(xray, snapshot.xray, saved.revision)
  const locked = applying || navigationDirty || savingDocument || loading
  if (!availableTargets.length && !availableXray.length) return null
  return <div className="flex flex-wrap items-center gap-2">
    <select className="min-w-0 max-w-full rounded-md border bg-background p-2 text-sm"
      aria-label={t('documentNodes.choose')} value={targetId} disabled={locked}
      onChange={event => setTargetId(event.target.value)}>
      <option value="">{t('documentNodes.choose')}</option>
      {availableTargets.map(node => <option key={node.node_uuid} value={node.node_uuid}>
        {node.display_name} · BlazeCore
      </option>)}
      {availableXray.map(node => <option key={node.node_uuid} value={node.node_uuid}>
        {node.display_name} · Xray
      </option>)}
    </select>
    {link && !locked ? <Button asChild size="sm"><Link to={link}>{t('serverCore.review')}</Link></Button>
      : <Button type="button" size="sm" disabled={!selectedTarget || locked}
        onClick={() => { if (selectedTarget) void applyRevision(selectedTarget) }}>
        {t('coreEditor.blaze.applyRevision', { revision: saved.revision })}
      </Button>}
  </div>
}

function AssignRevision({ model, props, tr }: AssignmentPanelPart) {
  const { canApply, navigationDirty, savingDocument, loading } = props
  const { applying, assignmentsLoading, assignmentsError, applyRevision, eligible, selected } = model
  if (!canApply) return null
  return (
    <>
      {eligible.length > 1 && <Button variant="outline" size="sm" disabled={applying || !selected.length || navigationDirty || loading || savingDocument || assignmentsLoading}
        onClick={() => void applyRevision(...selected)}>
        {tr('applyPlan')} ({selected.length})</Button>}
      {!assignmentsLoading && !assignmentsError && <TargetPicker model={model} props={props} tr={tr} />}
    </>
  )
}

function UnassignedTargets({ model, tr }: Pick<AssignmentPanelPart, 'model' | 'tr'>) {
  const { blocked, assignments } = model
  const unassigned = blocked.filter(node => !assignments.some(item => item.node_uuid === node.node_uuid))
  return (
    <>
      {unassigned.map(node =>
        <div key={node.node_uuid} className="flex flex-wrap gap-2 rounded-md border p-3 text-sm text-muted-foreground">
          <span className="break-all">{node.display_name}</span><span>{tr(node.reason)}</span>
        </div>)}
    </>
  )
}

function AssignmentRowControls({ model, props, tr, item }: AssignmentPanelPart & { item: BlazeAssignment }) {
  const { canApply, navigationDirty, savingDocument, loading, saved } = props
  const { applyRevision, applying, assignmentsLoading, matchesTarget, eligible } = model
  if (!canApply) return null
  const disabled = applying || navigationDirty || savingDocument || loading
  const canRestore = item.rollback_revision && matchesTarget(item) && assignmentRequest({ ...item, restore: true }, saved.revision)
  return <>
    {canRestore && <Button type="button" size="sm" variant="outline"
      disabled={disabled || assignmentsLoading}
      onClick={() => void applyRevision({ ...item, restore: true })}>
      {tr('restoreProfile')} · v{item.rollback_revision}
    </Button>}
    {eligible.includes(item) && <Button type="button" size="sm" disabled={disabled}
      onClick={() => void applyRevision(item)}>{tr('applyRevision', { revision: saved.revision })}</Button>}
  </>
}

function assignmentStatus(status: string) {
  switch (status) {
    case 'applied': return 'nodeApplied'
    case 'pending': return 'waitingForNode'
    case 'failed': return 'runtimeRejected'
    default: return 'statusUnknown'
  }
}

function AssignmentRow({ model, props, tr, item }: AssignmentPanelPart & { item: BlazeAssignment }) {
  const { blocked, targetIsCurrent, targets, selectedNodes, setSelectedNodes, eligible } = model
  const { node_uuid: nodeId, display_name: displayName } = item
  const reasons = blocked.filter(node => node.node_uuid === nodeId)
  const targetStatus = targets.some(node => node.node_uuid === nodeId) ? 'staleNode' : 'nodeUnavailable'
  const canSelect = props.canApply && eligible.length > 1 && eligible.includes(item)
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
      {canSelect && <input type="checkbox" aria-label={displayName}
        checked={selectedNodes.includes(nodeId)} onChange={event => setSelectedNodes(previous =>
          event.target.checked ? [...previous, nodeId] : previous.filter(id => id !== nodeId))} />}
      {reasons.map(node => <span key={node.node_uuid} className="text-muted-foreground">{tr(node.reason)}</span>)}
      {!targetIsCurrent(item) && reasons.length === 0 && <span className="text-muted-foreground">{tr(targetStatus)}</span>}
      <span className="text-muted-foreground">BlazeCore</span>
      <Link className="break-words font-medium text-primary hover:underline" to={`/nodes/registry/${nodeId}`}>{displayName}</Link>
      <span className="text-xs text-muted-foreground">{tr('pageAssignmentRevision', { version: item.source_config_revision, applied: item.applied_revision, profile: item.profile_revision, status: tr(assignmentStatus(item.status)) })}</span>
      {item.last_error && reasons.length === 0 && <span className="text-sm text-destructive">{tr(assignmentError(item.last_error))}</span>}
      <AssignmentRowControls model={model} props={props} tr={tr} item={item} />
    </div>
  )
}

function XrayRow({ item, catalog, props }: { item: XrayAssignment; catalog: XrayInventory; props: CoreAssignmentPanelProps }) {
  const { t } = useTranslation()
  const link = xrayAssignmentLink(item, catalog, props.saved.revision)
  const canReview = props.canApply && !props.navigationDirty && !props.savingDocument && !props.loading
  const state = item.ready ? 'coreEditor.blaze.nodeApplied' : item.runtime_status === 'pending' ? 'serverCore.waiting' : 'coreEditor.blaze.nodeUnavailable'
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
    <span className="text-muted-foreground">Xray</span>
    <Link className="break-all font-medium text-primary hover:underline" to={'/nodes/registry/' + item.node_uuid}>{item.display_name}</Link>
    <span className="text-xs text-muted-foreground">{t('documentNodes.revision', { revision: item.source_revision })} · {t(state)}</span>
    {canReview && link && item.source_revision !== props.saved.revision &&
      <Button size="sm" variant="outline" asChild><Link to={link}>{t('serverCore.review')}</Link></Button>}
  </div>
}

function AssignmentRows({ model, props, tr }: AssignmentPanelPart) {
  const { assignmentsLoading, assignmentsError, assignments } = model
  if (assignmentsLoading) return <p role="status" className="text-sm text-muted-foreground">{tr('pageAssignedLoading')}</p>
  if (assignmentsError) return <p role="alert" className="text-sm text-destructive">{tr('pageAssignedError')}</p>
  if (!assignments.length && !model.assignedXray.length) return <p className="rounded-md border p-4 text-sm text-muted-foreground">{tr('pageAssignedEmpty')}</p>
  const xray = model.snapshot.xray
  return <>
    {xray && model.assignedXray.map(item => <XrayRow key={item.node_uuid} item={item} catalog={xray} props={props} />)}
    {assignments.map(item => <AssignmentRow key={item.node_uuid} model={model} props={props} tr={tr} item={item} />)}
  </>
}

export function CoreAssignmentPanel(props: CoreAssignmentPanelProps) {
  const { url, saved, canApply, navigationDirty } = props
  const { t } = useTranslation()
  const tr: Translate = (key, values) => t('coreEditor.blaze.' + key, values)
  const model = useCoreAssignments(props)
  const { applying, assignmentsLoading, plans, refreshAssignments, closePlan, followUp } = model
  const currentPlan = canApply && plans && plans.url === url && plans.revision === saved.revision && !navigationDirty ? plans : null
  return (
    <section className="space-y-3" aria-label={tr('assignments')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{tr('pageAssignedTitle')}</h2>
        <Button type="button" size="sm" variant="outline" disabled={assignmentsLoading || applying} onClick={() => void refreshAssignments()}>{tr('pageAssignedReload')}</Button>
      </div>
      {currentPlan && <AssignmentPlanDialog url={url} name={saved.name} revision={currentPlan.revision} initial={currentPlan.items} onClose={closePlan} />}
      {applying && <p role="status" className="text-sm text-muted-foreground">{tr('checkingPlan')}</p>}
      {followUp.map(item => <FollowUpStatus key={item.plan.operation_id} model={model} item={item} canApply={canApply} tr={tr} />)}
      <AssignRevision model={model} props={props} tr={tr} />
      <UnassignedTargets model={model} tr={tr} />
      <AssignmentRows model={model} props={props} tr={tr} />
    </section>
  )
}

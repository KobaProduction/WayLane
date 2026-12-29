import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { assignmentError, isUnresolvedAssignment, planModes, type AssignmentPlan } from '../model/assignment-receipt'
import { ChangeInventory } from './change-inventory'

interface Props {
  item: AssignmentPlan
  busy: boolean
  statusCheck: string | null
  onCheck: (item: AssignmentPlan) => Promise<void>
}

type Text = (key: string) => string
type Mode = typeof planModes[keyof typeof planModes] | null

function PlanStatus({ item, mode, busy, tr }: { item: AssignmentPlan; mode: Mode; busy: boolean; tr: Text }) {
  const { target, plan } = item
  switch (plan.status) {
    case 'ready':
      if (busy) return <p role="status">{tr('sendingPlan')}</p>
      return mode && <p>{tr(mode.hint)}</p>
    case 'verifying': return <p role="status">{tr('checkingReceipt')}</p>
    case 'error': return <p role="alert" className="font-medium text-destructive">{tr(assignmentError(plan.error_code))}</p>
    case 'queued': return <p role="status" className="font-medium">{tr('waitingForNode')}</p>
    case 'applied': return <p role="status" className="font-medium">{tr(target.restore ? 'nodeRestored' : 'nodeApplied')}</p>
    default: return null
  }
}

export function AssignmentPlanCard({ item, busy, statusCheck, onCheck }: Props) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const { target, plan } = item
  const mode = plan.mode && Object.prototype.hasOwnProperty.call(planModes, plan.mode) ? planModes[plan.mode] : null
  return <article className="min-w-0 space-y-2 rounded-md border p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="min-w-0 break-all">{target.display_name}</strong>
      {mode && <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium">
        {mode.title || tr('unchanged')}
      </span>}
    </div>
    <div className="break-words text-xs text-muted-foreground">
      <CompactIdentifier value={target.node_uuid} /> · {tr('planGeneration')} {target.generation}
      {' · '}{tr('planProfile')} v{target.profile_revision}
      {plan.epoch && plan.native_generation && <> · {tr('checkedRuntime')} <bdi dir="ltr"><CompactIdentifier value={plan.epoch} /> / {plan.native_generation}</bdi></>}
    </div>
    <PlanStatus item={item} mode={mode} busy={busy} tr={tr} />
    {item.appliedRuntime && <p className="text-xs text-muted-foreground">
      {tr('confirmedRuntime')} <bdi dir="ltr"><CompactIdentifier value={item.appliedRuntime.epoch} /> / {item.appliedRuntime.generation}</bdi>
    </p>}
    {isUnresolvedAssignment(item) && <Button
      type="button" variant="outline" size="sm" disabled={busy || statusCheck !== null}
      onClick={() => void onCheck(item)}>
      {tr(statusCheck === target.node_uuid ? 'recheckingStatus' : 'recheckStatus')}
    </Button>}
    {plan.rollback_revision && <p className="font-medium">{tr('restoreProfile')} · v{plan.rollback_revision}</p>}
    <ChangeInventory plan={plan} />
    {plan.status === 'ready' && plan.disruptive && <p className="font-medium text-destructive">{tr('planRisk')}</p>}
  </article>
}

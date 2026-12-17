import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { useAssignmentPlanDialog, type AssignmentDialogStateInput } from '../model/use-assignment-plan-dialog'
import { AssignmentPlanCard } from './assignment-plan-card'

interface Props extends AssignmentDialogStateInput {
  name?: string
}

export function AssignmentPlanDialog({ url, name, revision, initial, onClose }: Props) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const { results, accepted, setAccepted, busy, statusCheck, close, ready, risk, onOpenChange, checkStatus, commit } =
    useAssignmentPlanDialog({ url, revision, initial, onClose })
  const locked = busy || statusCheck !== null
  return <Dialog open onOpenChange={onOpenChange}>
    <DialogContent showCloseButton={!locked} className="max-h-[92dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle className="break-words">{tr('applyPlan')}{name && <> · <bdi>{name}</bdi></>} · v{revision}</DialogTitle>
        <DialogDescription>{tr('planHint')}</DialogDescription></DialogHeader>
      <div className="max-h-[50dvh] space-y-3 overflow-y-auto" aria-busy={locked}>
        {results.map(item => <AssignmentPlanCard key={item.target.node_uuid} item={item} busy={busy} statusCheck={statusCheck} onCheck={checkStatus} />)}
      </div>
      {risk && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={accepted} disabled={locked}
        onChange={event => setAccepted(event.target.checked)} />{tr('acceptRisk')}</label>}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={locked} onClick={close}>{tr('closePlan')}</Button>
        {!!ready.length && <Button type="button" className="h-auto whitespace-normal" disabled={locked || (risk && !accepted)} onClick={() => void commit()}>
          {tr('confirmPlan')} ({ready.length})</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

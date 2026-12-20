import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { assignmentError, isUnresolvedAssignment, recheckAssignmentStatus } from '@/features/apply-core-profile'
import { Button } from '@/shared/ui/button'
import type { UnresolvedNodeAssignment } from '../model/use-blaze-node-panel'

type ReceiptProps = {
  pending: UnresolvedNodeAssignment
  update: (next: UnresolvedNodeAssignment | undefined) => void
  refresh: () => void
}

export function BlazeAssignmentReceipt({ pending, update, refresh }: ReceiptProps) {
  const { t } = useTranslation()
  const check = useMutation({
    mutationFn: () => recheckAssignmentStatus(pending.url, pending.item),
    retry: false,
    onSuccess(item) {
      if (isUnresolvedAssignment(item)) return update({ url: pending.url, item })
      update(undefined)
      if (item.plan.status === 'applied') toast.success(t('coreEditor.blaze.nodeApplied'))
      else toast.error(t('coreEditor.blaze.' + assignmentError(item.plan.error_code)))
      refresh()
    },
    onError: () => toast.error(t('coreEditor.blaze.statusUnknown')),
  })
  const waiting = pending.item.plan.status === 'queued' && pending.item.plan.error_code !== 'status_unknown'
  return <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
    {t(waiting ? 'coreEditor.blaze.waitingForNode' : 'coreEditor.blaze.statusUnknown')}
    <Button size="sm" variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>
      {t(check.isPending ? 'coreEditor.blaze.recheckingStatus' : 'coreEditor.blaze.recheckStatus')}
    </Button>
  </div>
}

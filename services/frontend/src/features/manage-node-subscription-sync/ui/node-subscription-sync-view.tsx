import { Button } from '@/shared/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/shared/ui/alert-dialog'
import type { TFunction } from 'i18next'
import type { NodeSubscriptionSyncPhase, NodeSubscriptionSyncTarget } from '../model/node-subscription-sync'

type SyncViewProps = {
  t: TFunction
  nodeName: string
  canConfirm: boolean
  phase: NodeSubscriptionSyncPhase
  target: NodeSubscriptionSyncTarget | null
  confirmation: NodeSubscriptionSyncTarget | null
  onRefresh: () => void
  onOpenConfirmation: () => void
  onCloseConfirmation: () => void
  onConfirm: () => void
}

function syncStatus(phase: NodeSubscriptionSyncPhase, t: TFunction): string | null {
  switch (phase) {
    case 'loading': return t('nodes.subscriptionSync.loading')
    case 'submitting': return t('nodes.subscriptionSync.submitting')
    case 'queued': return t('nodes.subscriptionSync.queued')
    case 'already_current': return t('nodes.subscriptionSync.alreadyCurrent')
    case 'unsupported': return t('nodes.subscriptionSync.unsupported')
    case 'needs_refresh': return t('nodes.subscriptionSync.needsRefresh')
    case 'failed': return t('nodes.subscriptionSync.failed')
    case 'applied': return t('nodes.subscriptionSync.applied')
    case 'unknown_result': return t('nodes.subscriptionSync.unknownResult')
    case 'unavailable': return t('nodes.subscriptionSync.unavailable')
    default: return null
  }
}

function SyncTargetFacts({ target, nodeName, t }: { target: NodeSubscriptionSyncTarget; nodeName: string; t: TFunction }) {
  return (
    <dl className="grid gap-1 break-words text-sm sm:grid-cols-[auto_1fr]">
      <dt>{t('nodes.subscriptionSync.node')}</dt>
      <dd>{nodeName} · {target.nodeUuid}</dd>
      <dt>{t('nodes.subscriptionSync.engine')}</dt>
      <dd>Xray</dd>
      <dt>{t('nodes.subscriptionSync.profile')}</dt>
      <dd>{target.sourceCoreId ?? t('nodes.subscriptionSync.localProfile')}</dd>
      <dt>{t('nodes.subscriptionSync.generation')}</dt>
      <dd>{target.generation}</dd>
    </dl>
  )
}

function SyncActionConfirm({ t, nodeName, phase, confirmation, canConfirm, onOpenConfirmation, onCloseConfirmation, onConfirm }: SyncViewProps) {
  const submitting = phase === 'submitting'
  const handleOpen = (open: boolean) => {
    if (open) onOpenConfirmation()
    else if (!submitting) onCloseConfirmation()
  }

  return (
    <AlertDialog open={confirmation !== null} onOpenChange={handleOpen}>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" disabled={!canConfirm}>
          {t('nodes.subscriptionSync.action')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('nodes.subscriptionSync.confirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('nodes.subscriptionSync.confirmDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        {confirmation && <SyncTargetFacts target={confirmation} nodeName={nodeName} t={t} />}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting}>{t('nodes.subscriptionSync.cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={submitting || !confirmation} onClick={event => {
            event.preventDefault()
            onConfirm()
          }}>{t('nodes.subscriptionSync.confirm')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function NodeSubscriptionSyncView(props: SyncViewProps) {
  const { t, nodeName, phase, target, onRefresh } = props
  const hint = syncStatus(phase, t)
  const busy = phase === 'loading' || phase === 'submitting'
  return (
    <section className="min-w-0 space-y-3 rounded-lg border p-4" aria-label={t('nodes.subscriptionSync.title')}>
      <h3 className="text-sm font-semibold">{t('nodes.subscriptionSync.title')}</h3>
      <p className="text-sm text-muted-foreground">{t('nodes.subscriptionSync.description')}</p>
      {target && <SyncTargetFacts target={target} nodeName={nodeName} t={t} />}
      {hint && <p role={phase === 'unavailable' || phase === 'unknown_result' ? 'alert' : 'status'} className="text-sm">{hint}</p>}
      <div className="flex flex-wrap gap-2">
        <SyncActionConfirm {...props} />
        <Button type="button" size="sm" variant="outline" onClick={onRefresh} disabled={busy}>
          {t('nodes.subscriptionSync.refresh')}
        </Button>
      </div>
    </section>
  )
}

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { emptyEgressHopPatch, nativeEgressHopChanges } from './native-egress-hop-patch'
import { BlazeCoreEgressHopFields } from './blazecore-egress-hop-fields'
import type { NativeEgressProtocol } from './native-egress-fields'
import type { BlazeEgressChange, BlazeEgressHopPatch } from '@/features/core-editor/kit/blaze-document-draft'

export type NativeHopSelection = {
  groupName: string
  pathName: string
  hopIndex: number
  protocol: NativeEgressProtocol
}

/** Existing PasarGuard form dialog, patching selected fields without a secret read. */
export function BlazeCoreEgressHopDialog({ target, onClose, onStage, onDirtyChange }: {
  target: NativeHopSelection
  onClose: () => void
  onStage: (change: BlazeEgressChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t(`coreEditor.blaze.${key}`)
  const [draft, setDraft] = useState(emptyEgressHopPatch)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const changes = nativeEgressHopChanges(target.protocol, draft)
  const dirty = Object.entries(draft).some(([key, value]) => key === 'amnezia'
    ? false : key === 'amneziaMode' ? value !== 'keep' : Boolean(value))
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

  function close() {
    if (pending) return
    onDirtyChange(false)
    onClose()
  }
  async function save() {
    setConfirm(false)
    if (pending || !changes) return
    setPending(true)
    try {
      const change: BlazeEgressChange = {
        operation: 'egress_hop_patch', group_name: target.groupName,
        path_name: target.pathName, hop_index: target.hopIndex,
        changes: changes as BlazeEgressHopPatch,
      }
      if (await onStage(change)) {
        toast.success(tr('draftStaged'))
        onDirtyChange(false)
        onClose()
      }
    } finally { setPending(false) }
  }
  return <>
    <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open) close() }}
      title={tr('egressHopEditTitle')} description={tr('egressHopWriteOnly')} showDescription
      initialData={emptyEgressHopPatch()} getCurrentData={() => draft} inlinePersistValidation={false}
      size="lg" footerExtra={<Button type="button" size="sm" disabled={!changes || pending}
        onClick={() => setConfirm(true)}>{tr('egressSave')}</Button>}>
      <div className="space-y-4">
        <p className="text-xs text-muted-foreground">{target.pathName} · {target.protocol.toUpperCase()} · {tr('egressHop')} {target.hopIndex + 1}</p>
        <BlazeCoreEgressHopFields mode="patch" protocol={target.protocol} index={target.hopIndex}
          disabled={pending} value={draft}
          onChange={changes => setDraft(current => ({ ...current, ...changes }))} />
        <p className="text-xs text-muted-foreground">{tr('egressNotApplied')}</p>
        {dirty && !changes && <p role="alert" className="text-xs text-destructive">{tr('egressHopInvalid')}</p>}
      </div>
    </CoreEditorFormDialog>
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('egressHopEditTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('egressHopChangeWarning')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!changes || pending} onClick={event => { event.preventDefault(); void save() }}>
          {tr('egressSave')}
        </AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </>
}

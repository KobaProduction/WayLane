import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { emptyEgressHopPatch, nativeEgressHopChanges } from './native-egress-hop-patch'
import { BlazeCoreEgressHopFields } from './blazecore-egress-hop-fields'
import type { NativeAwg } from '../../model/blaze/runtime-snapshots'
import type { NativeEgressProtocol } from './native-egress-fields'
import type { BlazeEgressChange, BlazeEgressHopPatch } from '../../lib/blaze-document-draft'

export type NativeHopSelection = {
  groupName: string
  pathName: string
  hopIndex: number
  protocol: NativeEgressProtocol
  amnezia?: NativeAwg
}

/** Existing shared form dialog, patching selected fields without a secret read. */
export function BlazeCoreEgressHopDialog({ target, onClose, onStage, onDirtyChange }: {
  target: NativeHopSelection
  onClose: () => void
  onStage: (change: BlazeEgressChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t(`coreEditor.blaze.${key}`)
  const [initial] = useState(() => emptyEgressHopPatch(target.amnezia))
  const [draft, setDraft] = useState(initial)
  const [pending, setPending] = useState(false)
  const changes = nativeEgressHopChanges(target.protocol, draft, target.amnezia)
  const active = draft.awg ? draft : { ...draft, amnezia: initial.amnezia }
  const dirty = JSON.stringify(active) !== JSON.stringify(initial)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

  function close() {
    if (pending) return
    onDirtyChange(false)
    onClose()
  }
  async function save() {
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
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open) close() }}
      title={tr('egressHopEditTitle')} description={tr('egressHopWriteOnly')} showDescription
      initialData={initial} getCurrentData={() => active} inlinePersistValidation={false}
      size="lg" footerExtra={<Button type="button" size="sm" disabled={!changes || pending}
        onClick={() => void save()}>{tr('draftStage')}</Button>}>
      <div className="space-y-4">
        <p className="text-xs text-muted-foreground">{target.pathName} · {t('coreEditor.blaze.egressHop', { number: target.hopIndex + 1 })}</p>
        <BlazeCoreEgressHopFields mode="patch" protocol={target.protocol} index={target.hopIndex}
          disabled={pending} value={draft}
          onChange={changes => setDraft(current => ({ ...current, ...changes }))} />
        {dirty && !changes && <p role="alert" className="text-xs text-destructive">{tr('egressHopInvalid')}</p>}
      </div>
    </CoreEditorFormDialog>
}

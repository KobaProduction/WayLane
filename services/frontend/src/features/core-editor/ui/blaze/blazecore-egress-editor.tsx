import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { BlazeCoreEgressHopFields } from './blazecore-egress-hop-fields'
import { newEgressHopFormValues, updateNewEgressHop } from './native-egress-hop-patch'
import {
  egressHopPayload, newEgressHop, validNativeEgressDraft,
  type EgressHopDraft, type NativeEgressProtocol,
} from './native-egress-fields'
import type { BlazeEgressChange } from '../../lib/blaze-document-draft'

function EgressDraftHop({ hop, index, count, isInsert, saving, supportedProtocols, moveHop, updateHop, removeHop, tr }: {
  hop: EgressHopDraft; index: number; count: number; isInsert: boolean; saving: boolean; supportedProtocols: NativeEgressProtocol[];
  moveHop: (index: number, direction: -1 | 1) => void; updateHop: (id: string, updater: (hop: EgressHopDraft) => EgressHopDraft) => void;
  removeHop: (id: string) => void; tr: (key: string, values?: Record<string, string | number>) => string;
}) {
  return <section className="min-w-0 space-y-3 rounded-md border p-3"
          aria-label={tr('egressHop', { number: index + 1 })}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium">{tr('egressHop', { number: index + 1 })}</h4>
            {!isInsert && <div className="flex flex-wrap items-center gap-1">
              <Button type="button" variant="ghost" size="icon" aria-label={tr('egressMoveUp')}
                disabled={saving || index === 0} onClick={() => moveHop(index, -1)}>
                <ArrowUp className="size-4" aria-hidden />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={tr('egressMoveDown')}
                disabled={saving || index >= count - 1} onClick={() => moveHop(index, 1)}>
                <ArrowDown className="size-4" aria-hidden />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={tr('egressRemoveHop')}
                disabled={saving || count <= 1}
                onClick={() => removeHop(hop.id)}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>}
          </div>
          <label className="block space-y-1.5 text-sm"><span>{tr('egressHopProtocol')}</span>
            <Select value={hop.protocol} disabled={saving}
              onValueChange={value => updateHop(hop.id, () => newEgressHop(value as NativeEgressProtocol))}>
              <SelectTrigger aria-label={`${tr('egressHopProtocol')} ${index + 1}`}><SelectValue /></SelectTrigger>
              <SelectContent>
                {supportedProtocols.includes('wireguard') && <SelectItem value="wireguard">WireGuard / AmneziaWG</SelectItem>}
                {supportedProtocols.includes('reality') && <SelectItem value="reality">REALITY / VLESS</SelectItem>}
              </SelectContent>
            </Select>
          </label>
          <BlazeCoreEgressHopFields mode="create" protocol={hop.protocol} index={index} disabled={saving}
            value={newEgressHopFormValues(hop)}
            onChange={changes => updateHop(hop.id, current => updateNewEgressHop(current, changes))} />
        </section>
}

/** A typed native engine adapter within the shared form dialog.
 * No existing client-chain credential can be loaded by this form. */
export function BlazeCoreEgressEditor({ groupName, pathName, insertPosition,
  initialProtocol, initialAmnezia, supportedProtocols, onClose, onStage, onDirtyChange }: {
  groupName?: string
  pathName?: string
  insertPosition?: number
  initialProtocol: NativeEgressProtocol
  initialAmnezia?: boolean
  supportedProtocols: NativeEgressProtocol[]
  onClose: () => void
  onStage: (change: BlazeEgressChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values)
  const [baseline] = useState(() => ({
    name: groupName ?? '', pathName: pathName ?? '',
    hops: [newEgressHop(initialProtocol, initialAmnezia)],
  }))
  const [draft, setDraft] = useState(baseline)
  const [saving, setSaving] = useState(false)
  const isPath = !!groupName
  const isInsert = pathName !== undefined && insertPosition !== undefined
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const canSave = !saving && validNativeEgressDraft(draft, isPath)
    && draft.hops.every(hop => supportedProtocols.includes(hop.protocol))
    && (!isInsert || (draft.hops.length === 1 && Number.isInteger(insertPosition) && insertPosition! >= 0))

  function updateHop(id: string, updater: (hop: EgressHopDraft) => EgressHopDraft) {
    setDraft(old => ({ ...old, hops: old.hops.map(hop => hop.id === id ? updater(hop) : hop) }))
  }
  function moveHop(index: number, direction: -1 | 1) {
    setDraft(old => {
      const next = [...old.hops]
      const newIndex = index + direction
      if (newIndex < 0 || newIndex >= next.length) return old
      ;[next[index], next[newIndex]] = [next[newIndex], next[index]]
      return { ...old, hops: next }
    })
  }
  async function save() {
    if (!canSave) return
    setSaving(true)
    try {
      const hops = draft.hops.map(egressHopPayload)
      const change: BlazeEgressChange = isInsert
        ? { operation: 'egress_hop_insert', group_name: groupName!, path_name: pathName!,
            position: insertPosition!, hop: hops[0] }
        : isPath
          ? { operation: 'egress_path_create', group_name: groupName!, path_name: draft.pathName, hops }
          : { operation: 'egress_group_create', name: draft.name, path_name: draft.pathName, hops }
      if (await onStage(change)) {
        toast.success(tr('draftStaged'))
        onClose()
      }
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={tr(isInsert ? 'egressInsertHopTitle' : isPath ? 'egressAddPathTitle' : 'egressCreateTitle')}
    description={tr('egressDescription')} showDescription size="lg" inlinePersistValidation={false}
    initialData={baseline} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {saving ? tr('groupSaving') : tr('egressSave')}
    </Button>}>
    <div className="space-y-4">
      {isInsert ? <p className="text-sm text-muted-foreground">
        {groupName} · {pathName} · {tr('egressHop', { number: insertPosition! + 1 })}
      </p> : <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressGroupName')}</span>
          <Input aria-label={tr('egressGroupName')} value={draft.name} disabled={saving || isPath}
            onChange={event => setDraft(old => ({ ...old, name: event.target.value }))} maxLength={128}
            placeholder="vpn-egress" />
        </label>
        <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressPathName')}</span>
          <Input aria-label={tr('egressPathName')} value={draft.pathName} disabled={saving}
            onChange={event => setDraft(old => ({ ...old, pathName: event.target.value }))} maxLength={128}
            placeholder="edge-primary" />
        </label>
      </div>}
      <p className="text-xs text-muted-foreground">{tr('egressWarning')}</p>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{tr('egressHopCount', { count: draft.hops.length })}</h3>
          {!isInsert && <Button type="button" variant="outline" size="sm" disabled={saving || draft.hops.length >= 3 || supportedProtocols.length === 0}
            onClick={() => setDraft(old => ({ ...old, hops: [...old.hops, newEgressHop(supportedProtocols[0])] }))}>
            <Plus className="me-2 size-4" aria-hidden />{tr('egressAddHop')}
          </Button>}
        </div>
        {draft.hops.map((hop, index) => <EgressDraftHop key={hop.id} hop={hop} index={index} count={draft.hops.length}
          isInsert={isInsert} saving={saving} supportedProtocols={supportedProtocols} moveHop={moveHop} updateHop={updateHop}
          removeHop={id => setDraft(old => ({ ...old, hops: old.hops.filter(item => item.id !== id) }))} tr={tr} />)}
      </div>
      <p className="text-xs text-muted-foreground">{tr('egressNotApplied')}</p>
      {!canSave && <p role="status" className="text-xs text-muted-foreground">{tr('egressValidation')}</p>}
    </div>
  </CoreEditorFormDialog>
}

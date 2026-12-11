import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { $fetch } from '@/service/http'
import { BlazeCoreEgressHopFields } from './blazecore-egress-hop-fields'
import { newEgressHopFormValues, updateNewEgressHop } from './native-egress-hop-patch'
import {
  egressHopPayload, nativeEgressRequest, newEgressHop, validNativeEgressDraft,
  type EgressHopDraft, type NativeEgressProtocol,
} from './native-egress-fields'

/** A typed native engine adapter within the original PasarGuard form dialog.
 * No existing client-chain credential can be loaded by this form. */
export function BlazeCoreEgressEditor({ configId, revision, groupName, pathName, insertPosition,
  initialProtocol, initialAmnezia, supportedProtocols, onClose, onSaved, onDirtyChange }: {
  configId: string
  revision: number
  groupName?: string
  pathName?: string
  insertPosition?: number
  initialProtocol: NativeEgressProtocol
  initialAmnezia?: boolean
  supportedProtocols: NativeEgressProtocol[]
  onClose: () => void
  onSaved: () => void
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
  const endpoint = `/api/core-configurations/blazecore/${configId}/egress-groups`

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
      if (isInsert) {
        await $fetch(`${endpoint}/${encodeURIComponent(groupName!)}/paths/${encodeURIComponent(pathName!)}/hops`, {
          method: 'POST', body: {
            expected_revision: revision, position: insertPosition, hop: egressHopPayload(draft.hops[0]),
          },
        })
      } else {
        const request = nativeEgressRequest(draft, isPath, revision)
        await $fetch(isPath ? `${endpoint}/${encodeURIComponent(groupName!)}/paths` : endpoint,
          { method: 'POST', body: request })
      }
      toast.success(tr('egressSaved'))
      onClose()
      onSaved()
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409 ? tr('egressConflict') : tr('egressSaveError'))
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
        {draft.hops.map((hop, index) => <section key={hop.id} className="min-w-0 space-y-3 rounded-md border p-3"
          aria-label={tr('egressHop', { number: index + 1 })}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium">{tr('egressHop', { number: index + 1 })}</h4>
            {!isInsert && <div className="flex flex-wrap items-center gap-1">
              <Button type="button" variant="ghost" size="icon" aria-label={tr('egressMoveUp')}
                disabled={saving || index === 0} onClick={() => moveHop(index, -1)}>
                <ArrowUp className="size-4" aria-hidden />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={tr('egressMoveDown')}
                disabled={saving || index >= draft.hops.length - 1} onClick={() => moveHop(index, 1)}>
                <ArrowDown className="size-4" aria-hidden />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={tr('egressRemoveHop')}
                disabled={saving || draft.hops.length <= 1}
                onClick={() => setDraft(old => ({ ...old, hops: old.hops.filter(item => item.id !== hop.id) }))}>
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
        </section>)}
      </div>
      <p className="text-xs text-muted-foreground">{tr('egressNotApplied')}</p>
      {!canSave && <p role="status" className="text-xs text-muted-foreground">{tr('egressValidation')}</p>}
    </div>
  </CoreEditorFormDialog>
}

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { generateWireGuardKeyPair, generateWireGuardPresharedKey, getWireGuardPublicKey } from '@/utils/wireguard'
import { $fetch } from '@/service/http'
import { NATIVE_AWG_NUMBER_FIELDS } from './native-wireguard-fields'
import {
  nativeEgressRequest, newEgressHop, validNativeEgressDraft,
  type EgressHopDraft, type NativeEgressProtocol,
} from './native-egress-fields'

/** A typed native engine adapter within the original PasarGuard form dialog.
 * No existing client-chain credential can be loaded by this form. */
export function BlazeCoreEgressEditor({ configId, revision, groupName, initialProtocol,
  initialAmnezia, supportedProtocols, onClose, onSaved, onDirtyChange }: {
  configId: string
  revision: number
  groupName?: string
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
    name: groupName ?? '', pathName: '',
    hops: [newEgressHop(initialProtocol, initialAmnezia)],
  }))
  const [draft, setDraft] = useState(baseline)
  const [saving, setSaving] = useState(false)
  const isPath = !!groupName
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const canSave = !saving && validNativeEgressDraft(draft, isPath)
    && draft.hops.every(hop => supportedProtocols.includes(hop.protocol))
  const endpoint = `/api/core-configurations/blazecore/${configId}/egress-groups`

  function updateHop(id: string, updater: (hop: EgressHopDraft) => EgressHopDraft) {
    setDraft(old => ({ ...old, hops: old.hops.map(hop => hop.id === id ? updater(hop) : hop) }))
  }
  function update(id: string, patch: Partial<EgressHopDraft>) {
    updateHop(id, hop => ({ ...hop, ...patch }))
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
      const request = nativeEgressRequest(draft, isPath, revision)
      await $fetch(isPath ? `${endpoint}/${encodeURIComponent(groupName)}/paths` : endpoint,
        { method: 'POST', body: request })
      toast.success(tr('egressSaved'))
      onClose()
      onSaved()
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409 ? tr('egressConflict') : tr('egressSaveError'))
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={tr(isPath ? 'egressAddPathTitle' : 'egressCreateTitle')}
    description={tr('egressDescription')} showDescription size="lg" inlinePersistValidation={false}
    initialData={baseline} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {saving ? tr('groupSaving') : tr('egressSave')}
    </Button>}>
    <div className="space-y-4">
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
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
      </div>
      <p className="text-xs text-muted-foreground">{tr('egressWarning')}</p>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{tr('egressHopCount', { count: draft.hops.length })}</h3>
          <Button type="button" variant="outline" size="sm" disabled={saving || draft.hops.length >= 3 || supportedProtocols.length === 0}
            onClick={() => setDraft(old => ({ ...old, hops: [...old.hops, newEgressHop(supportedProtocols[0])] }))}>
            <Plus className="me-2 size-4" aria-hidden />{tr('egressAddHop')}
          </Button>
        </div>
        {draft.hops.map((hop, index) => <section key={hop.id} className="min-w-0 space-y-3 rounded-md border p-3"
          aria-label={tr('egressHop', { number: index + 1 })}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium">{tr('egressHop', { number: index + 1 })}</h4>
            <div className="flex flex-wrap items-center gap-1">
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
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressHopProtocol')}</span>
              <Select value={hop.protocol} disabled={saving}
                onValueChange={value => updateHop(hop.id, () => newEgressHop(value as NativeEgressProtocol))}>
                <SelectTrigger aria-label={tr('egressHopProtocol')}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {supportedProtocols.includes('wireguard') && <SelectItem value="wireguard">WireGuard / AmneziaWG</SelectItem>}
                  {supportedProtocols.includes('reality') && <SelectItem value="reality">REALITY / VLESS</SelectItem>}
                </SelectContent>
              </Select>
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressEndpoint')}</span>
              <Input aria-label={tr('egressEndpoint')} value={hop.endpoint} disabled={saving} dir="ltr"
                onChange={event => update(hop.id, { endpoint: event.target.value.trim() })} />
            </label>
          </div>
          {hop.protocol === 'wireguard' ? <>
            <label className="block space-y-1.5 text-sm"><span>{tr('wgPrivateKey')}</span>
              <PasswordInput aria-label={tr('wgPrivateKey')} autoComplete="new-password" dir="ltr"
                value={hop.privateKey} disabled={saving}
                onChange={event => update(hop.id, { privateKey: event.target.value.trim() })} />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" disabled={saving}
                onClick={() => update(hop.id, { privateKey: generateWireGuardKeyPair().privateKey })}>
                {tr('wgGenerateKey')}
              </Button>
              {getWireGuardPublicKey(hop.privateKey) && <code className="min-w-0 break-all text-xs text-muted-foreground">
                {tr('wgPublicKey')}: {getWireGuardPublicKey(hop.privateKey)}
              </code>}
            </div>
            <label className="block space-y-1.5 text-sm"><span>{tr('egressPeerPublicKey')}</span>
              <Input aria-label={tr('egressPeerPublicKey')} dir="ltr" value={hop.peerPublicKey} disabled={saving}
                onChange={event => update(hop.id, { peerPublicKey: event.target.value.trim() })} />
            </label>
            <div className="space-y-2 rounded-md border p-3">
              <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerPresharedKey')}</span>
                <PasswordInput aria-label={tr('wgPeerPresharedKey')} autoComplete="new-password" dir="ltr"
                  value={hop.preSharedKey} disabled={saving}
                  onChange={event => update(hop.id, { preSharedKey: event.target.value.trim() })} />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">{tr('wgPeerPskOptionalHint')}</p>
                <Button type="button" size="sm" variant="outline" disabled={saving}
                  onClick={() => update(hop.id, { preSharedKey: generateWireGuardPresharedKey() })}>
                  {tr('wgPeerGeneratePsk')}
                </Button>
              </div>
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressTunnel')}</span>
                <Input aria-label={tr('egressTunnel')} dir="ltr" value={hop.address} disabled={saving}
                  onChange={event => update(hop.id, { address: event.target.value.trim() })} />
              </label>
              <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressAllowed')}</span>
                <Input aria-label={tr('egressAllowed')} dir="ltr" value={hop.allowedIp} disabled={saving}
                  onChange={event => update(hop.id, { allowedIp: event.target.value.trim() })} />
              </label>
              <label className="block min-w-0 space-y-1.5 text-sm"><span>MTU</span>
                <Input aria-label="MTU" inputMode="numeric" value={hop.mtu} disabled={saving}
                  onChange={event => update(hop.id, { mtu: event.target.value })} />
              </label>
              <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressKeepalive')}</span>
                <Input aria-label={tr('egressKeepalive')} inputMode="numeric" value={hop.keepalive} disabled={saving}
                  onChange={event => update(hop.id, { keepalive: event.target.value })} />
              </label>
            </div>
            <div className="space-y-3 border-t pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">AmneziaWG 3.1</span>
                <Switch checked={hop.awg} aria-label="AmneziaWG 3.1" disabled={saving}
                  onCheckedChange={checked => update(hop.id, { awg: checked })} />
              </div>
              {hop.awg && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {NATIVE_AWG_NUMBER_FIELDS.map(key => <label key={key} className="block space-y-1.5 text-sm">
                  <span>{key.toUpperCase()}</span>
                  <Input aria-label={`${key.toUpperCase()} ${index + 1}`} inputMode="numeric"
                    value={hop.amnezia[key]} disabled={saving}
                    onChange={event => update(hop.id, { amnezia: { ...hop.amnezia, [key]: event.target.value } })} />
                </label>)}
              </div>}
            </div>
          </> : <div className="space-y-3">
            <label className="block space-y-1.5 text-sm"><span>{tr('egressRealityPublicKey')}</span>
              <Input aria-label={tr('egressRealityPublicKey')} dir="ltr" value={hop.realityPublicKey} disabled={saving}
                onChange={event => update(hop.id, { realityPublicKey: event.target.value.trim() })} />
            </label>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('realitySni')}</span>
                <Input aria-label={tr('realitySni')} dir="ltr" value={hop.realitySni} disabled={saving}
                  onChange={event => update(hop.id, { realitySni: event.target.value.trim() })} />
              </label>
              <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('realityVlessUuid')}</span>
                <Input aria-label={tr('realityVlessUuid')} dir="ltr" value={hop.realityUserId} disabled={saving}
                  onChange={event => update(hop.id, { realityUserId: event.target.value.trim() })} />
              </label>
            </div>
            <p className="text-xs text-muted-foreground">{tr('egressRealityHint')}</p>
          </div>}
        </section>)}
      </div>
      <p className="text-xs text-muted-foreground">{tr('egressNotApplied')}</p>
      {!canSave && <p role="status" className="text-xs text-muted-foreground">{tr('egressValidation')}</p>}
    </div>
  </CoreEditorFormDialog>
}

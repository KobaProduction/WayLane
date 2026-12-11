import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Switch } from '@/components/ui/switch'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { generateWireGuardKeyPair, getWireGuardPublicKey } from '@/utils/wireguard'
import { $fetch } from '@/service/http'
import {
  initialNativeWgDraft, nativeWgDraftValid, nativeWgObfuscation, nativeWgRequest,
  NATIVE_AWG_NUMBER_FIELDS, type WireGuardListener,
} from './native-wireguard-fields'

export type { WireGuardListener } from './native-wireguard-fields'

/** PasarGuard editor form for native WG/AWG; existing keys and peers are write-only. */
export function BlazeCoreWireGuardDialog({ configId, revision, item, newAmnezia, onClose, onSaved, onDirtyChange }: {
  configId: string
  revision: number
  item: WireGuardListener | 'new'
  newAmnezia?: boolean
  onClose: () => void
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const [baseline] = useState(() => initialNativeWgDraft(item, newAmnezia))
  const [draft, setDraft] = useState(baseline)
  const [saving, setSaving] = useState(false)
  const isNew = item === 'new'
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  const currentKey = useMemo(() => getWireGuardPublicKey(draft.privateKey), [draft.privateKey])
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const valid = nativeWgDraftValid(draft, isNew)
  const canSave = !saving && valid && (isNew || dirty)
  const url = `/api/core-configurations/blazecore/${configId}/wireguard-listeners`

  function generateKeys() {
    if (saving || !isNew) return
    const pair = generateWireGuardKeyPair()
    setDraft(old => ({ ...old, privateKey: pair.privateKey }))
  }

  async function save() {
    if (!canSave || nativeWgObfuscation(draft) === undefined) return
    setSaving(true)
    try {
      const body = { expected_revision: revision, ...nativeWgRequest(draft, isNew) }
      if (isNew) await $fetch(url, { method: 'POST', body })
      else await $fetch(`${url}/${encodeURIComponent(item.name)}`, { method: 'PATCH', body })
      toast.success(tr('wgSaved'))
      onClose()
      onSaved()
    } catch (error) {
      toast.error((error as { status?: number }).status === 409 ? tr('wgConflict') : tr('wgSaveError'))
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={tr(isNew ? 'wgNewTitle' : 'wgEditTitle')}
    description={tr('wgDescription')} showDescription size="lg" inlinePersistValidation={false}
    initialData={baseline} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {saving ? tr('groupSaving') : tr('routeConfirmSave')}
    </Button>}>
    <div className="space-y-4">
      <label className="block space-y-1.5 text-sm"><span>{tr('wgName')}</span>
        <Input aria-label={tr('wgName')} maxLength={128} value={draft.name} disabled={!isNew || saving}
          onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} placeholder="wg-private" />
      </label>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px_100px]">
        <label className="block space-y-1.5 text-sm"><span>{tr('wgBindAddress')}</span>
          <Input aria-label={tr('wgBindAddress')} value={draft.bindHost} disabled={saving} onChange={event => setDraft(value => ({ ...value, bindHost: event.target.value }))} />
        </label>
        <label className="block space-y-1.5 text-sm"><span>{tr('wgUdpPort')}</span>
          <Input aria-label={tr('wgUdpPort')} inputMode="numeric" value={draft.port} disabled={saving} onChange={event => setDraft(value => ({ ...value, port: event.target.value }))} />
        </label>
        <label className="block space-y-1.5 text-sm"><span>MTU</span>
          <Input aria-label="MTU" inputMode="numeric" value={draft.mtu} disabled={saving} onChange={event => setDraft(value => ({ ...value, mtu: event.target.value }))} />
        </label>
      </div>
      {isNew ? <>
        <div className="space-y-3 rounded-md border p-3">
          <h3 className="text-sm font-semibold">{tr('wgKeysTitle')}</h3>
          <label className="block space-y-1.5 text-sm"><span>{tr('wgPrivateKey')}</span>
            <PasswordInput aria-label={tr('wgPrivateKey')} autoComplete="new-password" dir="ltr"
              value={draft.privateKey} disabled={saving} onChange={event => setDraft(value => ({ ...value, privateKey: event.target.value.trim() }))} />
          </label>
          <div className="flex flex-wrap gap-2 items-center">
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={generateKeys}>{tr('wgGenerateKey')}</Button>
            {currentKey && <p className="min-w-0 break-all text-xs text-muted-foreground">{tr('wgPublicKey')}: <code>{currentKey}</code></p>}
          </div>
          <label className="block space-y-1.5 text-sm"><span>{tr('wgTunnelAddress')}</span>
            <Input aria-label={tr('wgTunnelAddress')} dir="ltr" value={draft.tunnelAddress} disabled={saving}
              onChange={event => setDraft(value => ({ ...value, tunnelAddress: event.target.value.trim() }))} />
          </label>
        </div>
        <div className="space-y-3 rounded-md border p-3">
          <h3 className="text-sm font-semibold">{tr('wgPeerTitle')}</h3>
          <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerPublicKey')}</span>
            <Input aria-label={tr('wgPeerPublicKey')} dir="ltr" value={draft.peerPublicKey} disabled={saving}
              onChange={event => setDraft(value => ({ ...value, peerPublicKey: event.target.value.trim() }))} />
          </label>
          <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerAllowedIp')}</span>
            <Input aria-label={tr('wgPeerAllowedIp')} dir="ltr" value={draft.peerAllowedIp} disabled={saving}
              onChange={event => setDraft(value => ({ ...value, peerAllowedIp: event.target.value.trim() }))} />
          </label>
        </div>
      </> : <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
        {tr('wgProtectedHint')} · {tr('wgPeerCount', { count: item.peer_count })}
      </p>}
      <div className="space-y-3 rounded-md border p-3">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-1"><h3 className="text-sm font-semibold">AmneziaWG 3.1</h3>
            <p className="text-xs text-muted-foreground">{tr('wgAmneziaHint')}</p></div>
          <Switch aria-label="AmneziaWG 3.1" checked={draft.awg} disabled={saving}
            onCheckedChange={checked => setDraft(value => ({ ...value, awg: checked }))} />
        </div>
        {draft.awg && <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
          {NATIVE_AWG_NUMBER_FIELDS.map(field => <label key={field} className="block space-y-1.5 text-sm">
            <span>{field.toUpperCase()}</span>
            <Input aria-label={field.toUpperCase()} inputMode="numeric" disabled={saving} value={draft.amnezia[field]}
              onChange={event => setDraft(value => ({ ...value, amnezia: { ...value.amnezia, [field]: event.target.value } }))} />
          </label>)}
        </div>}
      </div>
      {!valid && <p role="status" className="text-xs text-muted-foreground">{tr('wgValidationHint')}</p>}
      <p className="text-xs text-muted-foreground">{tr('wgNotApplied')}</p>
    </div>
  </CoreEditorFormDialog>
}

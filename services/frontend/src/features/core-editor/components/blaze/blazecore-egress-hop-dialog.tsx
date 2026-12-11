import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { NATIVE_AWG_NUMBER_FIELDS } from './native-wireguard-fields'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { WireGuardPresharedKeyInput } from '@/features/core-editor/components/shared/wireguard-psk-input'
import { generateWireGuardKeyPair } from '@/utils/wireguard'
import { $fetch } from '@/service/http'
import { emptyEgressHopPatch, nativeEgressHopChanges } from './native-egress-hop-patch'
import type { NativeEgressProtocol } from './native-egress-fields'

export type NativeHopSelection = {
  groupName: string
  pathName: string
  hopIndex: number
  protocol: NativeEgressProtocol
}

/** Existing PasarGuard form dialog, patching selected fields without a secret read. */
export function BlazeCoreEgressHopDialog({ configId, revision, target, onClose, onSaved, onDirtyChange }: {
  configId: string
  revision: number
  target: NativeHopSelection
  onClose: () => void
  onSaved: () => void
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

  function update(key: keyof typeof draft, value: string | boolean) {
    setDraft(current => ({ ...current, [key]: value }))
  }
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
      await $fetch(`/api/core-configurations/blazecore/${configId}/egress-groups/${encodeURIComponent(target.groupName)}/paths/${encodeURIComponent(target.pathName)}/hops/${target.hopIndex}`, {
        method: 'PATCH', body: { expected_revision: revision, ...changes },
      })
      toast.success(tr('egressHopSaved'))
      onDirtyChange(false)
      onSaved()
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409 ? tr('egressConflict') : tr('egressSaveError'))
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
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('egressEndpoint')}</span>
            <Input dir="ltr" aria-label={tr('egressEndpoint')} disabled={pending} value={draft.endpoint}
              placeholder="edge.example.org:443" onChange={event => update('endpoint', event.target.value)} />
          </label>
          {target.protocol === 'wireguard' ? <>
            <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('wgPrivateKey')}</span>
              <div className="flex min-w-0 gap-2">
                <PasswordInput dir="ltr" autoComplete="new-password" disabled={pending} aria-label={tr('wgPrivateKey')}
                  className="min-w-0 flex-1" value={draft.privateKey} onChange={event => update('privateKey', event.target.value)} />
                <Button type="button" variant="outline" size="sm" disabled={pending}
                  onClick={() => update('privateKey', generateWireGuardKeyPair().privateKey)}>{tr('wgGenerateKey')}</Button>
              </div>
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('egressPeerPublicKey')}</span>
              <Input dir="ltr" aria-label={tr('egressPeerPublicKey')} disabled={pending} value={draft.peerPublicKey}
                onChange={event => update('peerPublicKey', event.target.value)} />
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('wgPeerPresharedKey')}</span>
              <WireGuardPresharedKeyInput value={draft.preSharedKey} disabled={pending || draft.clearPreSharedKey}
                generateLabel={tr('wgPeerGeneratePsk')} aria-label={tr('wgPeerPresharedKey')}
                onChange={value => update('preSharedKey', value)} />
            </label>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Switch checked={draft.clearPreSharedKey} disabled={pending}
                onCheckedChange={value => setDraft(current => ({ ...current, clearPreSharedKey: value,
                  preSharedKey: value ? '' : current.preSharedKey }))} aria-label={tr('wgPeerClearPsk')} />
              {tr('wgPeerClearPsk')}
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressTunnel')}</span>
              <Input dir="ltr" aria-label={tr('egressTunnel')} disabled={pending} value={draft.tunnelAddress}
                onChange={event => update('tunnelAddress', event.target.value)} placeholder="10.77.0.2/32" />
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressAllowed')}</span>
              <Input dir="ltr" aria-label={tr('egressAllowed')} disabled={pending} value={draft.allowedIp}
                onChange={event => update('allowedIp', event.target.value)} placeholder="0.0.0.0/0" />
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm"><span>MTU</span>
              <Input dir="ltr" aria-label="MTU" inputMode="numeric" disabled={pending} value={draft.mtu}
                onChange={event => update('mtu', event.target.value)} placeholder="1408" />
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('egressKeepalive')}</span>
              <Input dir="ltr" aria-label={tr('egressKeepalive')} inputMode="numeric" disabled={pending} value={draft.keepalive}
                onChange={event => update('keepalive', event.target.value)} placeholder="25" />
            </label>
            <div className="space-y-2 sm:col-span-2">
              <label className="block space-y-1.5 text-sm"><span>{tr('egressAmneziaMode')}</span>
                <Select value={draft.amneziaMode} disabled={pending}
                  onValueChange={value => update('amneziaMode', value)}>
                  <SelectTrigger aria-label={tr('egressAmneziaMode')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="keep">{tr('egressAmneziaKeep')}</SelectItem>
                    <SelectItem value="replace">{tr('egressAmneziaReplace')}</SelectItem>
                    <SelectItem value="clear">{tr('egressAmneziaClear')}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              {draft.amneziaMode === 'replace' && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {NATIVE_AWG_NUMBER_FIELDS.map(field => <label key={field} className="block space-y-1.5 text-sm">
                  <span>{field.toUpperCase()}</span>
                  <Input dir="ltr" inputMode="numeric" disabled={pending}
                    aria-label={`AmneziaWG ${field.toUpperCase()}`} value={draft.amnezia[field]}
                    onChange={event => setDraft(current => ({ ...current,
                      amnezia: { ...current.amnezia, [field]: event.target.value } }))} />
                </label>)}
              </div>}
            </div>
          </> : <>
            <label className="block min-w-0 space-y-1.5 text-sm sm:col-span-2"><span>{tr('egressRealityPublicKey')}</span>
              <Input dir="ltr" aria-label={tr('egressRealityPublicKey')} disabled={pending} value={draft.realityPublicKey}
                onChange={event => update('realityPublicKey', event.target.value)} />
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('realitySni')}</span>
              <Input dir="ltr" aria-label={tr('realitySni')} disabled={pending} value={draft.realitySni}
                onChange={event => update('realitySni', event.target.value)} />
            </label>
            <label className="block min-w-0 space-y-1.5 text-sm"><span>{tr('realityVlessUuid')}</span>
              <Input dir="ltr" aria-label={tr('realityVlessUuid')} disabled={pending} value={draft.realityUserId}
                onChange={event => update('realityUserId', event.target.value)} />
            </label>
          </>}
        </div>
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

import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Plus, Trash2 } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Input } from '@/shared/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import type { NativeWireGuardPeerPresetField } from '../../lib/native-preset-slots'
import type { BlazeInboundChange } from '../../lib/blaze-document-draft'
import { PasswordInput } from '@/shared/ui/password-input'
import { AmneziaFields, TunnelProtocolSelect } from './tunnel-protocol'
import { Switch } from '@/shared/ui/switch'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { WireGuardPresharedKeyInput } from '../shared/wireguard-psk-input'
import { generateWireGuardKeyPair, getWireGuardPublicKey } from '@/entities/core-config'
import {
  initialNativeWgDraft, nativeWgConflict, nativeWgDraftValid, nativeWgObfuscation, nativeWgRequest, peerRouteConflict,
  nativeWireGuardCidr, nativeWireGuardKey,
} from './native-wireguard-fields'

import type { NativeWireGuardPeer, NativeWireGuardPeerInventory, UdpListener, WireGuardListener } from '../../model/blaze/runtime-snapshots'

type PeerDraft = {
  index: number | null
  allowedIp: string
  originalAllowedIp: string
  publicKey: string
  presharedKey: string
  clearPresharedKey: boolean
  hadPresharedKey: boolean
}


type WireGuardDialogProps = {
  revision: number
  item: WireGuardListener | 'new'
  listeners: WireGuardListener[]
  udpListeners?: UdpListener[]
  peerInventory: NativeWireGuardPeerInventory | null
  onClose: () => void
  onStage: (change: BlazeInboundChange) => Promise<boolean>
  allowPeerOperations: boolean
  allowPresetBinding: boolean
  onDirtyChange: (dirty: boolean) => void
  onBindPeerPreset: (name: string, peerIndex: number, field: NativeWireGuardPeerPresetField) => void
}
type Translate = (key: string, values?: Record<string, number | string>) => string
type ControlProps = {
  draft: ReturnType<typeof initialNativeWgDraft>; saving: boolean; tr: Translate;
  setDraft: Dispatch<SetStateAction<ReturnType<typeof initialNativeWgDraft>>>;
}

function peerRequest(name: string, peerDraft: PeerDraft): BlazeInboundChange {
  const key = peerDraft.presharedKey ? { pre_shared_key: peerDraft.presharedKey } : {}
  if (peerDraft.index === null) return {
    operation: 'wireguard_peer_create', name, allowed_ip: peerDraft.allowedIp, public_key: peerDraft.publicKey, ...key,
  }
  return {
    operation: 'wireguard_peer_update', name, index: peerDraft.index, allowed_ip: peerDraft.allowedIp, ...key,
    ...(peerDraft.clearPresharedKey ? { clear_pre_shared_key: true } : {}),
  }
}

function peerDraftChanged(peer: PeerDraft | null) {
  return !!peer && (peer.allowedIp !== peer.originalAllowedIp ||
    !!peer.publicKey || !!peer.presharedKey || peer.clearPresharedKey)
}

function peerDraftValid(peerDraft: PeerDraft | null) {
  if (!peerDraft || !nativeWireGuardCidr(peerDraft.allowedIp, true)) return false
  if (peerDraft.presharedKey && (peerDraft.clearPresharedKey || !nativeWireGuardKey(peerDraft.presharedKey))) return false
  if (peerDraft.index === null) return nativeWireGuardKey(peerDraft.publicKey)
  return peerDraft.allowedIp !== peerDraft.originalAllowedIp || !!peerDraft.presharedKey || peerDraft.clearPresharedKey
}

function WireGuardListenerFields({ draft, saving, tr, setDraft, isNew }: ControlProps & { isNew: boolean }) {
  return <>      <label className="block space-y-1.5 text-sm"><span>{tr('wgName')}</span>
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
  </>
}

function WireGuardWriteOnlyFields({ draft, saving, tr, setDraft, currentKey, generateKeys }: ControlProps & {
  currentKey: ReturnType<typeof getWireGuardPublicKey>; generateKeys: () => void;
}) {
  return <>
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
          <p className="text-xs text-muted-foreground">{tr('wgPoolHint')}</p>
        </div>
        <div className="space-y-3 rounded-md border p-3">
          <label className="flex items-center justify-between gap-3 text-sm font-medium">
            {tr('wgPeerTitle')}
            <Switch checked={draft.manualPeer} disabled={saving} onCheckedChange={manualPeer => setDraft(value => ({ ...value, manualPeer }))} />
          </label>
          {draft.manualPeer && <>
          <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerPublicKey')}</span>
            <Input aria-label={tr('wgPeerPublicKey')} dir="ltr" value={draft.peerPublicKey} disabled={saving}
              onChange={event => setDraft(value => ({ ...value, peerPublicKey: event.target.value.trim() }))} />
          </label>
          <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerAllowedIp')}</span>
            <Input aria-label={tr('wgPeerAllowedIp')} dir="ltr" value={draft.peerAllowedIp} disabled={saving}
              onChange={event => setDraft(value => ({ ...value, peerAllowedIp: event.target.value.trim() }))} />
          </label>
          <div className="space-y-2">
            <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerPresharedKey')}</span>
              <WireGuardPresharedKeyInput value={draft.peerPresharedKey} disabled={saving}
                aria-label={tr('wgPeerPresharedKey')} generateLabel={tr('wgPeerGeneratePsk')}
                onChange={value => setDraft(draft => ({ ...draft, peerPresharedKey: value.trim() }))} />
            </label>
            <p className="text-xs text-muted-foreground">{tr('wgPeerPskOptionalHint')}</p>
          </div>
          </>}
        </div>
        </>
}

function canRemovePeer(inventory: NativeWireGuardPeerInventory | null) {
  return !!inventory && (inventory.peer_count > 1 || !!inventory.can_remove_last)
}

type PeerRowProps = {
  peer: NativeWireGuardPeer; name: string; removable: boolean; beginPeer: (index: number) => void; setRemovingPeer: (peer: NativeWireGuardPeer) => void;
  tr: Translate; allowPresetBinding: boolean; canEditPeers: boolean; peerDraft: PeerDraft | null;
  onBindPeerPreset: WireGuardDialogProps['onBindPeerPreset'];
}

function NativePeerRow({ peer, name, removable, beginPeer, setRemovingPeer, tr, allowPresetBinding, canEditPeers, peerDraft, onBindPeerPreset }: PeerRowProps) {
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-b-0 last:pb-0">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{tr('wgPeerNumber', { number: peer.index + 1 })}</span>
                {peer.has_pre_shared_key && <Badge variant="outline">{tr('wgPeerProtectedPsk')}</Badge>}
              </div>
              <code className="block break-all text-xs text-muted-foreground">{peer.allowed_ip}</code>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={!canEditPeers || !!peerDraft} onClick={() => beginPeer(peer.index)}>
                {tr('wgPeerEdit')}
              </Button>
              {peer.preset_fields?.length > 0 && <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm"
                    disabled={!allowPresetBinding || !canEditPeers || !!peerDraft} aria-label={`${tr('presetLinkToField')} · ${tr('wgPeerNumber', { number: peer.index + 1 })}`}>
                    {tr('presetLinkToField')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {peer.preset_fields.map(field => <DropdownMenuItem key={field}
                    onSelect={() => onBindPeerPreset(name, peer.index, field)}>
                    {tr(`presetField_${field.replace(/\./g, '_')}`)}
                  </DropdownMenuItem>)}
                </DropdownMenuContent>
              </DropdownMenu>}
              <Button type="button" variant="outline" size="sm" aria-label={tr('wgPeerDelete')}
                disabled={!canEditPeers || !!peerDraft || !removable} onClick={() => setRemovingPeer(peer)}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
}

type PeerFormProps = {
  peerDraft: PeerDraft; saving: boolean; tr: Translate; cancelLabel: string; setPeerDraft: Dispatch<SetStateAction<PeerDraft | null>>;
  canSavePeer: boolean; savePeer: () => Promise<void>;
}

function NativePeerDraft({ peerDraft, saving, tr, cancelLabel, setPeerDraft, canSavePeer, savePeer }: PeerFormProps) {
  return <div className="space-y-3 rounded-md bg-muted/30 p-3">
          <h4 className="text-sm font-medium">{peerDraft.index === null ? tr('wgPeerAdd') : tr('wgPeerEdit')}</h4>
          {peerDraft.index === null && <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerPublicKey')}</span>
            <Input aria-label={tr('wgPeerPublicKey')} dir="ltr" value={peerDraft.publicKey} disabled={saving}
              onChange={event => setPeerDraft(value => value ? { ...value, publicKey: event.target.value.trim() } : value)} />
          </label>}
          <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerAllowedIp')}</span>
            <Input aria-label={tr('wgPeerAllowedIp')} dir="ltr" value={peerDraft.allowedIp} disabled={saving}
              onChange={event => setPeerDraft(value => value ? { ...value, allowedIp: event.target.value.trim() } : value)} />
          </label>
          <div className="space-y-2 rounded-md border p-3">
            <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerPresharedKey')}</span>
              <WireGuardPresharedKeyInput value={peerDraft.presharedKey}
                disabled={saving || peerDraft.clearPresharedKey}
                aria-label={tr('wgPeerPresharedKey')} generateLabel={tr('wgPeerGeneratePsk')}
                onChange={text => setPeerDraft(value => value ? { ...value,
                  presharedKey: text.trim(), clearPresharedKey: false } : value)} />
            </label>
            <p className="text-xs text-muted-foreground">
              {tr(peerDraft.hadPresharedKey ? 'wgPeerPskProtectedHint' : 'wgPeerPskOptionalHint')}
            </p>
            {peerDraft.index !== null && peerDraft.hadPresharedKey && <label className="flex items-center gap-2 text-sm">
              <Switch checked={peerDraft.clearPresharedKey} disabled={saving}
                onCheckedChange={checked => setPeerDraft(value => value ? { ...value,
                  clearPresharedKey: checked, presharedKey: checked ? '' : value.presharedKey } : value)}
                aria-label={tr('wgPeerClearPsk')} />
              {tr('wgPeerClearPsk')}
            </label>}
          </div>
          <p className="text-xs text-muted-foreground">{tr('wgPeerModifyHint')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => setPeerDraft(null)}>{cancelLabel}</Button>
            <Button type="button" size="sm" disabled={!canSavePeer} onClick={() => void savePeer()}>{tr('routeConfirmSave')}</Button>
          </div>
        </div>
}

function WireGuardPeerWorkspace(props: Omit<PeerRowProps, 'peer' | 'removable' | 'beginPeer'> & Omit<PeerFormProps, 'peerDraft'> & {
  peerInventory: NativeWireGuardPeerInventory | null; peerRevisionMatches: boolean; beginPeer: (index: number | null) => void;
}) {
  const { peerInventory, name, peerRevisionMatches, beginPeer, setRemovingPeer, tr, allowPresetBinding, canEditPeers,
    saving, peerDraft, canSavePeer, savePeer, setPeerDraft, cancelLabel, onBindPeerPreset } = props
  return <section className="min-w-0 space-y-3 rounded-md border p-3" aria-label={tr('wgPeersTitle')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{tr('wgPeersTitle')}</h3>
            <p className="text-xs text-muted-foreground">{tr('wgPeersDescription')}</p>
          </div>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!canEditPeers || !!peerDraft || (peerInventory?.peer_count ?? 0) >= 32}
              onClick={() => beginPeer(null)}><Plus className="me-2 size-4" aria-hidden />{tr('wgPeerAdd')}</Button>
          </div>
        </div>
        {peerInventory && <>
          {!peerInventory.editable && <p role="status" className="text-xs text-muted-foreground">{tr('wgPeersCustomPolicy')}</p>}
          {!peerRevisionMatches && <p role="alert" className="text-xs text-destructive">{tr('wgConflict')}</p>}
          {peerInventory.peers.map(peer => <NativePeerRow key={peer.index} peer={peer} name={name}
            removable={canRemovePeer(peerInventory)} beginPeer={beginPeer} setRemovingPeer={setRemovingPeer}
            tr={tr} allowPresetBinding={allowPresetBinding} canEditPeers={canEditPeers} peerDraft={peerDraft} onBindPeerPreset={onBindPeerPreset} />)}
        </>}
        {peerDraft && <NativePeerDraft peerDraft={peerDraft} saving={saving} tr={tr} cancelLabel={cancelLabel}
          setPeerDraft={setPeerDraft} canSavePeer={canSavePeer} savePeer={savePeer} />}
      </section>
}

function NativePeerRemove({ removingPeer, setRemovingPeer, saving, canEditPeers, peerInventory, removePeer, tr, cancelLabel }: {
  removingPeer: NativeWireGuardPeer | null; setRemovingPeer: Dispatch<SetStateAction<NativeWireGuardPeer | null>>;
  saving: boolean; canEditPeers: boolean; peerInventory: NativeWireGuardPeerInventory | null;
  removePeer: () => Promise<void>; tr: Translate; cancelLabel: string;
}) {
  return <AlertDialog open={removingPeer !== null} onOpenChange={open => { if (!open && !saving) setRemovingPeer(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('wgPeerRemoveTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('wgPeerRemoveDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={saving}>{cancelLabel}</AlertDialogCancel>
        <AlertDialogAction disabled={!canEditPeers || !canRemovePeer(peerInventory)} onClick={event => { event.preventDefault(); void removePeer() }}>
          {tr('wgPeerDelete')}
        </AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
}

function TunnelValidation({ conflict, valid, tr }: {
  conflict: ReturnType<typeof nativeWgConflict>; valid: boolean; tr: Translate
}) {
  if (conflict) return <p role="alert" className="text-xs text-destructive">{tr(conflict.message, { name: conflict.name })}</p>
  if (valid) return null
  return <p role="status" className="text-xs text-muted-foreground">{tr('wgValidationHint')}</p>
}

/** shared editor form for native WG/AWG; existing keys and peers are write-only. */
export function BlazeCoreWireGuardDialog({ revision, item, listeners, udpListeners, peerInventory, onClose,
  onStage, allowPeerOperations, allowPresetBinding, onDirtyChange, onBindPeerPreset }: WireGuardDialogProps) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const [baseline] = useState(() => initialNativeWgDraft(item, false, listeners, udpListeners))
  const [draft, setDraft] = useState(baseline)
  const [saving, setSaving] = useState(false)
  const [peerDraft, setPeerDraft] = useState<PeerDraft | null>(null)
  const [removingPeer, setRemovingPeer] = useState<NativeWireGuardPeer | null>(null)
  const isNew = item === 'new'
  const active = draft.awg ? draft : { ...draft, amnezia: baseline.amnezia }
  const formDirty = JSON.stringify(active) !== JSON.stringify(baseline)
  const peerDirty = peerDraftChanged(peerDraft)
  const dirty = formDirty || peerDirty
  const currentKey = useMemo(() => getWireGuardPublicKey(draft.privateKey), [draft.privateKey])
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const peerConflict = peerDraft && item !== 'new' ? peerRouteConflict(peerDraft.allowedIp, peerDraft.index, item, listeners) : undefined
  const conflict = peerConflict ?? nativeWgConflict(draft, item, listeners, udpListeners)
  const valid = !conflict && nativeWgDraftValid(draft, isNew)
  const canSave = !saving && valid && !peerDirty && (isNew || formDirty)
  const peerRevisionMatches = peerInventory?.revision === revision
  const canEditPeers = allowPeerOperations && !isNew && !saving && !formDirty && !!peerInventory?.editable && peerRevisionMatches
  const canSavePeer = canEditPeers && !peerConflict && peerDraftValid(peerDraft)

  function beginPeer(index: number | null) {
    if (!canEditPeers) return
    const peer = peerInventory?.peers.find(item => item.index === index)
    if (index !== null && !peer) return
    setPeerDraft({ index, originalAllowedIp: peer?.allowed_ip ?? '',
      allowedIp: peer?.allowed_ip ?? '', publicKey: '', presharedKey: '',
      clearPresharedKey: false, hadPresharedKey: peer?.has_pre_shared_key ?? false })
  }

  async function stageChange(change: BlazeInboundChange, done: () => void) {
    setSaving(true)
    try {
      if (await onStage(change)) {
        toast.success(tr('draftStaged'))
        done()
      }
    } finally { setSaving(false) }
  }

  async function savePeer() {
    if (!peerDraft || !canSavePeer || !peerRevisionMatches || isNew) return
    await stageChange(peerRequest(item.name, peerDraft), () => setPeerDraft(null))
  }

  async function removePeer() {
    if (!removingPeer || !canEditPeers || !canRemovePeer(peerInventory) || isNew) return
    await stageChange({ operation: 'wireguard_peer_remove', name: item.name, index: removingPeer.index }, () => setRemovingPeer(null))
  }

  function generateKeys() {
    if (saving || !isNew) return
    const pair = generateWireGuardKeyPair()
    setDraft(old => ({ ...old, privateKey: pair.privateKey }))
  }

  async function save() {
    if (!canSave || nativeWgObfuscation(draft) === undefined) return
    const change: BlazeInboundChange = isNew
      ? { operation: 'wireguard_create', ...nativeWgRequest(draft, true) }
      : { operation: 'wireguard_update', name: item.name, ...nativeWgRequest(draft, false) }
    await stageChange(change, onClose)
  }

  const controls = { draft, saving, tr, setDraft }
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={tr(isNew ? 'wgNewTitle' : 'wgEditTitle', { protocol: draft.awg ? 'AmneziaWG 3.1' : 'WireGuard' })}
    size="lg" inlinePersistValidation={false}
    initialData={{ ...baseline, peerChanges: null }}
    getCurrentData={() => ({ ...active, peerChanges: peerDirty ? peerDraft : null })}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {tr('draftStage')}
    </Button>}>
    <div className="space-y-4">
      <TunnelProtocolSelect awg={draft.awg} disabled={saving}
        onChange={awg => setDraft(value => ({ ...value, awg }))} />
      <WireGuardListenerFields {...controls} isNew={isNew} />
      {draft.awg && <AmneziaFields disabled={saving} values={draft.amnezia}
        onChange={amnezia => setDraft(value => ({ ...value, amnezia }))} />}
      {isNew ? <WireGuardWriteOnlyFields {...controls} currentKey={currentKey} generateKeys={generateKeys} />
        : <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
          {item.addresses?.map(address => <code key={address} dir="ltr" className="block mb-1">{address}</code>)}
          {tr('wgProtectedHint')} · {tr('wgPeerCount', { count: item.peer_count })}
        </p>}
      {!isNew && <WireGuardPeerWorkspace name={item.name} peerInventory={peerInventory} peerRevisionMatches={peerRevisionMatches}
        beginPeer={beginPeer} setRemovingPeer={setRemovingPeer} tr={tr} allowPresetBinding={allowPresetBinding} canEditPeers={canEditPeers}
        saving={saving} peerDraft={peerDraft} canSavePeer={canSavePeer} savePeer={savePeer} setPeerDraft={setPeerDraft}
        cancelLabel={t('cancel')} onBindPeerPreset={onBindPeerPreset} />}
      <TunnelValidation conflict={conflict} valid={valid} tr={tr} />
      <p className="text-xs text-muted-foreground">{tr('wgNotApplied')}</p>
    </div>
    <NativePeerRemove removingPeer={removingPeer} setRemovingPeer={setRemovingPeer} saving={saving}
      canEditPeers={canEditPeers} peerInventory={peerInventory} removePeer={removePeer} tr={tr} cancelLabel={t('cancel')} />
  </CoreEditorFormDialog>
}

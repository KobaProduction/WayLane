import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Plus, Trash2 } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { NativeWireGuardPeerPresetField } from '@/features/core-editor/kit/native-preset-slots'
import type { BlazeInboundChange } from '@/features/core-editor/kit/blaze-document-draft'
import { PasswordInput } from '@/components/ui/password-input'
import { Switch } from '@/components/ui/switch'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { WireGuardPresharedKeyInput } from '@/features/core-editor/components/shared/wireguard-psk-input'
import { generateWireGuardKeyPair, getWireGuardPublicKey } from '@/utils/wireguard'
import { $fetch } from '@/service/http'
import {
  initialNativeWgDraft, nativeWgDraftValid, nativeWgObfuscation, nativeWgRequest,
  nativeWireGuardCidr, nativeWireGuardKey, NATIVE_AWG_NUMBER_FIELDS, type WireGuardListener,
} from './native-wireguard-fields'

export type { WireGuardListener } from './native-wireguard-fields'

type Peer = { index: number; allowed_ip: string; has_pre_shared_key: boolean;
  preset_fields: NativeWireGuardPeerPresetField[] }
type PeerInventory = { revision: number; name: string; peer_count: number; editable: boolean; peers: Peer[] }
type PeerDraft = {
  index: number | null
  allowedIp: string
  originalAllowedIp: string
  publicKey: string
  presharedKey: string
  clearPresharedKey: boolean
  hadPresharedKey: boolean
}

/** PasarGuard editor form for native WG/AWG; existing keys and peers are write-only. */
export function BlazeCoreWireGuardDialog({ configId, revision, item, newAmnezia, onClose, onSaved,
  onStage, allowPeerOperations, onDirtyChange, onBindPeerPreset }: {
  configId: string
  revision: number
  item: WireGuardListener | 'new'
  newAmnezia?: boolean
  onClose: () => void
  onSaved: () => void
  onStage: (change: BlazeInboundChange) => Promise<boolean>
  allowPeerOperations: boolean
  onDirtyChange: (dirty: boolean) => void
  onBindPeerPreset: (name: string, peerIndex: number, field: NativeWireGuardPeerPresetField) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const [baseline] = useState(() => initialNativeWgDraft(item, newAmnezia))
  const [draft, setDraft] = useState(baseline)
  const [saving, setSaving] = useState(false)
  const [peerInventory, setPeerInventory] = useState<PeerInventory | null>(null)
  const [peerLoading, setPeerLoading] = useState(false)
  const [peerError, setPeerError] = useState(false)
  const [peerDraft, setPeerDraft] = useState<PeerDraft | null>(null)
  const [removingPeer, setRemovingPeer] = useState<Peer | null>(null)
  const isNew = item === 'new'
  const formDirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  const peerDirty = !!peerDraft && (peerDraft.allowedIp !== peerDraft.originalAllowedIp ||
    !!peerDraft.publicKey || !!peerDraft.presharedKey || peerDraft.clearPresharedKey)
  const dirty = formDirty || peerDirty
  const currentKey = useMemo(() => getWireGuardPublicKey(draft.privateKey), [draft.privateKey])
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const valid = nativeWgDraftValid(draft, isNew)
  const canSave = !saving && valid && !peerDirty && (isNew || formDirty)
  const url = `/api/core-configurations/blazecore/${configId}/wireguard-listeners`
  const peersUrl = !isNew ? `${url}/${encodeURIComponent(item.name)}/peers` : ''

  useEffect(() => {
    if (isNew) return
    let cancelled = false
    setPeerLoading(true)
    setPeerError(false)
    void $fetch<PeerInventory>(peersUrl, { retry: 0 })
      .then(result => { if (!cancelled) setPeerInventory(result) })
      .catch(() => { if (!cancelled) setPeerError(true) })
      .finally(() => { if (!cancelled) setPeerLoading(false) })
    return () => { cancelled = true }
  }, [isNew, peersUrl])

  const peerRevisionMatches = peerInventory?.revision === revision
  const canEditPeers = allowPeerOperations && !isNew && !saving && !formDirty && !!peerInventory?.editable && peerRevisionMatches
  const canSavePeer = !!peerDraft && canEditPeers && nativeWireGuardCidr(peerDraft.allowedIp, true)
    && (!peerDraft.presharedKey || nativeWireGuardKey(peerDraft.presharedKey))
    && !(peerDraft.clearPresharedKey && !!peerDraft.presharedKey)
    && (peerDraft.index === null ? nativeWireGuardKey(peerDraft.publicKey) :
      peerDraft.allowedIp !== peerDraft.originalAllowedIp || !!peerDraft.presharedKey || peerDraft.clearPresharedKey)

  function beginPeer(index: number | null) {
    if (!canEditPeers) return
    const peer = peerInventory?.peers.find(item => item.index === index)
    if (index !== null && !peer) return
    setPeerDraft({ index, originalAllowedIp: peer?.allowed_ip ?? '',
      allowedIp: peer?.allowed_ip ?? '', publicKey: '', presharedKey: '',
      clearPresharedKey: false, hadPresharedKey: peer?.has_pre_shared_key ?? false })
  }

  async function savePeer() {
    if (!peerDraft || !canSavePeer || !peerRevisionMatches) return
    setSaving(true)
    try {
      const body = { expected_revision: revision, allowed_ip: peerDraft.allowedIp,
        ...(peerDraft.index === null ? { public_key: peerDraft.publicKey } : {}),
        ...(peerDraft.presharedKey ? { pre_shared_key: peerDraft.presharedKey } : {}),
        ...(peerDraft.clearPresharedKey ? { clear_pre_shared_key: true } : {}),
      }
      if (peerDraft.index === null) await $fetch(peersUrl, { method: 'POST', body })
      else await $fetch(`${peersUrl}/${peerDraft.index}`, { method: 'PATCH', body })
      toast.success(tr('wgPeerSaved'))
      setPeerDraft(null)
      onClose()
      onSaved()
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409 ? tr('wgConflict') : tr('wgPeerError'))
    } finally { setSaving(false) }
  }

  async function removePeer() {
    if (!removingPeer || !canEditPeers || (peerInventory?.peer_count ?? 0) <= 1) return
    setSaving(true)
    try {
      await $fetch(`${peersUrl}/${removingPeer.index}?expected_revision=${revision}`, { method: 'DELETE' })
      toast.success(tr('wgPeerRemoved'))
      setRemovingPeer(null)
      onClose()
      onSaved()
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409 ? tr('wgConflict') : tr('wgPeerError'))
    } finally { setSaving(false) }
  }

  function generateKeys() {
    if (saving || !isNew) return
    const pair = generateWireGuardKeyPair()
    setDraft(old => ({ ...old, privateKey: pair.privateKey }))
  }

  async function save() {
    if (!canSave || nativeWgObfuscation(draft) === undefined) return
    setSaving(true)
    try {
      const change: BlazeInboundChange = isNew
        ? { operation: 'wireguard_create', ...nativeWgRequest(draft, true) }
        : { operation: 'wireguard_update', name: item.name, ...nativeWgRequest(draft, false) }
      if (await onStage(change)) {
        toast.success(tr('draftStaged'))
        onClose()
      }
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={tr(isNew ? 'wgNewTitle' : 'wgEditTitle')}
    description={tr('wgDescription')} showDescription size="lg" inlinePersistValidation={false}
    initialData={{ ...baseline, peerChanges: null }}
    getCurrentData={() => ({ ...draft, peerChanges: peerDirty ? peerDraft : null })}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {tr('draftStage')}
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
          <div className="space-y-2">
            <label className="block space-y-1.5 text-sm"><span>{tr('wgPeerPresharedKey')}</span>
              <WireGuardPresharedKeyInput value={draft.peerPresharedKey} disabled={saving}
                aria-label={tr('wgPeerPresharedKey')} generateLabel={tr('wgPeerGeneratePsk')}
                onChange={value => setDraft(draft => ({ ...draft, peerPresharedKey: value.trim() }))} />
            </label>
            <p className="text-xs text-muted-foreground">{tr('wgPeerPskOptionalHint')}</p>
          </div>
        </div>
      </> : <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
        {tr('wgProtectedHint')} · {tr('wgPeerCount', { count: item.peer_count })}
      </p>}
      {!isNew && <section className="min-w-0 space-y-3 rounded-md border p-3" aria-label={tr('wgPeersTitle')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{tr('wgPeersTitle')}</h3>
            <p className="text-xs text-muted-foreground">{tr('wgPeersDescription')}</p>
          </div>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!canEditPeers || !!peerDraft}
              onClick={() => beginPeer(null)}><Plus className="me-2 size-4" aria-hidden />{tr('wgPeerAdd')}</Button>
          </div>
        </div>
        {peerLoading && <p role="status" className="text-xs text-muted-foreground">{tr('wgPeersLoading')}</p>}
        {peerError && <p role="alert" className="text-xs text-destructive">{tr('wgPeersLoadError')}</p>}
        {peerInventory && <>
          {!peerInventory.editable && <p role="status" className="text-xs text-muted-foreground">{tr('wgPeersCustomPolicy')}</p>}
          {!peerRevisionMatches && <p role="alert" className="text-xs text-destructive">{tr('wgConflict')}</p>}
          {peerInventory.peers.map(peer => <div key={peer.index} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-b-0 last:pb-0">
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
                    disabled={!canEditPeers || !!peerDraft} aria-label={`${tr('presetLinkToField')} · ${tr('wgPeerNumber', { number: peer.index + 1 })}`}>
                    {tr('presetLinkToField')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {peer.preset_fields.map(field => <DropdownMenuItem key={field}
                    onSelect={() => onBindPeerPreset(item.name, peer.index, field)}>
                    {tr(`presetField_${field.replace(/\./g, '_')}`)}
                  </DropdownMenuItem>)}
                </DropdownMenuContent>
              </DropdownMenu>}
              <Button type="button" variant="outline" size="sm" aria-label={tr('wgPeerDelete')}
                disabled={!canEditPeers || !!peerDraft || peerInventory.peer_count <= 1} onClick={() => setRemovingPeer(peer)}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          </div>)}
        </>}
        {peerDraft && <div className="space-y-3 rounded-md bg-muted/30 p-3">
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
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => setPeerDraft(null)}>{t('cancel')}</Button>
            <Button type="button" size="sm" disabled={!canSavePeer} onClick={() => void savePeer()}>{tr('routeConfirmSave')}</Button>
          </div>
        </div>}
      </section>}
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
    <AlertDialog open={removingPeer !== null} onOpenChange={open => { if (!open && !saving) setRemovingPeer(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('wgPeerRemoveTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('wgPeerRemoveDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={saving}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!canEditPeers || (peerInventory?.peer_count ?? 0) <= 1} onClick={event => { event.preventDefault(); void removePeer() }}>
          {tr('wgPeerDelete')}
        </AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </CoreEditorFormDialog>
}

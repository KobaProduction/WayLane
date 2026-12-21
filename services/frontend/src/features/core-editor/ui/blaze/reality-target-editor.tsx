import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { RealityPrivateKeyField, RealityShortIdField } from '@/entities/core-config'
import { $fetch } from '@/shared/api/http'
import {
  applyProtectedRealityTargetDrafts, findGuardedTargets, protectedRealityTargetDrafts, validRealityTargetDrafts,
  type NativeRealityTargetDraft,
} from './native-reality-targets'
import type { RealityListener } from '../../model/blaze/runtime-snapshots'

import type { RealityPresetSlot } from '../../model/blaze/blaze-route-query'
import type { BlazeEntryChange } from '../../lib/blaze-document-draft'

type ProtectedSnapshot = { revision: number; document: unknown; targets: NativeRealityTargetDraft[] }
type RealityDialogProps = {
  configId: string
  revision: number
  item: RealityListener
  targetDocument?: unknown
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  onBindPreset: (index: number, slot: RealityPresetSlot) => void
  onClose: () => void
  onDirtyChange: (dirty: boolean) => void
}
type Translate = (key: string, values?: Record<string, number | string>) => string

function RealityTargetFields({ target, loading, publicKey, updateTarget, setPublicKey, tr, bindPreset }: {
  bindPreset?: RealityDialogProps['onBindPreset']
  target: NativeRealityTargetDraft; loading: boolean; publicKey?: string; tr: Translate;
  updateTarget: (index: number, update: (target: NativeRealityTargetDraft) => NativeRealityTargetDraft) => void;
  setPublicKey: (value: string) => void
}) {
  return <fieldset
      className="min-w-0 space-y-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-semibold">
        {tr('realityTargetTitle', { index: target.targetIndex + 1 })}
      </legend>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={!bindPreset}
          onClick={() => bindPreset?.(target.targetIndex, 'reality.material')}>{tr('useRealityPreset')}</Button>
      </div>
      <RealityPrivateKeyField label={tr('realityTargetPrivateKey')} generateLabel={tr('wgGenerateKey')}
        value={target.privateKey} disabled={loading} placeholder={tr('realityTargetKeepCurrent')}
        onChange={(privateKey, nextPublicKey) => {
          updateTarget(target.targetIndex, current => ({ ...current, privateKey }))
          setPublicKey(nextPublicKey)
        }}>
        <Button type="button" size="sm" variant="outline" disabled={!bindPreset}
          onClick={() => bindPreset?.(target.targetIndex, 'reality.private_key')}>{tr('useFieldPreset')}</Button>
      </RealityPrivateKeyField>
      {publicKey && <p className="min-w-0 break-all text-xs text-muted-foreground">
        {tr('wgPublicKey')}: <code>{publicKey}</code>
      </p>}
      {target.hasDestination
        ? <label className="block min-w-0 space-y-1.5 text-sm">
          <span>{tr('realityTargetDestination')}</span>
          <Input dir="ltr" maxLength={259} value={target.destination} disabled={loading}
            placeholder={tr('realityTargetKeepCurrent')}
            onChange={event => updateTarget(target.targetIndex, current => ({
              ...current, destination: event.target.value.trim().toLowerCase(),
            }))} />
        </label>
        : <p className="text-xs text-muted-foreground">{tr('realityTargetDestinationDefault')}</p>}
      {target.shortIds.length === 0
        ? <p className="text-xs text-muted-foreground">{tr('realityTargetShortIdsDefault')}</p>
        : <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {target.shortIds.map((value, index) => <RealityShortIdField key={index}
            label={tr('realityTargetShortId', { index: index + 1 })} generateLabel={tr('realityGenerate')}
            value={value} disabled={loading} placeholder={tr('realityTargetKeepCurrent')}
            onChange={next => updateTarget(target.targetIndex, current => ({
              ...current, shortIds: current.shortIds.map((item, position) => position === index ? next : item),
            }))} />)}
        </div>}
      {target.shortIds.length > 0 && <Button type="button" size="sm" variant="outline" disabled={!bindPreset}
        onClick={() => bindPreset?.(target.targetIndex, 'reality.short_ids')}>{tr('useShortIdPreset')}</Button>}
      {!target.managed && <label className="block min-w-0 space-y-1.5 text-sm">
        <span>{tr('realityTargetVlessUuid')}</span>
        <div className="flex min-w-0 gap-2">
          <Input dir="ltr" maxLength={36} value={target.vlessUserId} disabled={loading}
            placeholder={tr('realityTargetKeepCurrent')}
            onChange={event => updateTarget(target.targetIndex, current => ({
              ...current, vlessUserId: event.target.value.trim().toLowerCase(),
            }))} />
          <Button type="button" size="sm" variant="outline" disabled={loading}
            onClick={() => updateTarget(target.targetIndex, current => ({
              ...current, vlessUserId: crypto.randomUUID(),
            }))}>{tr('realityGenerate')}</Button>
        </div>
      </label>}
      {target.vision !== undefined && <label className="flex min-w-0 items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
        <span>{tr('realityTargetVision')}</span>
        <Switch checked={target.vision} disabled={loading}
          onCheckedChange={value => updateTarget(target.targetIndex, current => ({ ...current, vision: value }))} />
      </label>}
      {target.maxTimeDiff !== undefined && <label className="block min-w-0 space-y-1.5 text-sm">
        <span>{tr('realityTargetMaxTimeDiff')}</span>
        <Input dir="ltr" type="number" min={0} max={86400000} step={1} value={target.maxTimeDiff}
          disabled={loading} onChange={event => updateTarget(target.targetIndex, current => ({
            ...current, maxTimeDiff: event.target.value,
          }))} />
      </label>}
    </fieldset>
}

export function BlazeCoreRealityTargetsDialog({
  configId, revision, item, targetDocument, onStage, onBindPreset, onClose, onDirtyChange,
}: RealityDialogProps) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t('coreEditor.blaze.' + key, values)
  const [snapshot, setSnapshot] = useState<ProtectedSnapshot | null>(null)
  const [drafts, setDrafts] = useState<NativeRealityTargetDraft[]>([])
  const [publicKeys, setPublicKeys] = useState<Record<number, string>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const dirty = snapshot !== null && JSON.stringify(drafts) !== JSON.stringify(snapshot.targets)
  const valid = validRealityTargetDrafts(drafts)
  const stale = snapshot !== null && snapshot.revision !== revision
  const canStage = !loading && !loadError && !!snapshot && dirty && valid && !stale
  const url = '/api/core-configurations/blazecore/' + configId + '/protected-json'

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

  useEffect(() => {
    if (snapshot) return
    const controller = new AbortController()
    const { signal } = controller
    const source = targetDocument
      ? Promise.resolve({ document: targetDocument, revision })
      : $fetch<{ revision: number; document: unknown }>(url, { retry: 0, signal })
    void source.then(result => {
      if (signal.aborted) return
      const targets = protectedRealityTargetDrafts(result.document, item.name, false)
      if (!targets || result.revision !== revision) { setLoadError(true); return }
      setSnapshot({ ...result, targets })
      setDrafts(targets)
    }).catch(() => { if (!signal.aborted) setLoadError(true) })
      .finally(() => { if (!signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [url, item.name, revision, snapshot, targetDocument])

  function updateTarget(targetIndex: number, update: (target: NativeRealityTargetDraft) => NativeRealityTargetDraft) {
    setDrafts(current => current.map(target =>
      target.targetIndex === targetIndex ? update(target) : target))
  }

  async function stage() {
    if (!canStage || !snapshot) return
    const nextDocument = applyProtectedRealityTargetDrafts(snapshot.document, item.name, drafts)
    const targets = nextDocument && findGuardedTargets(nextDocument, item.name)
    if (!targets) {
      toast.error(tr('realityTargetsSaveError'))
      return
    }
    if (await onStage({ operation: 'reality_targets_update', name: item.name, targets })) onClose()
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open) onClose() }}
    title={tr('realityTargetsTitle')}
    description={tr('realityTargetsDescription')} showDescription size="lg" inlinePersistValidation={false}
    initialData={snapshot?.targets ?? []} getCurrentData={() => drafts}
    footerExtra={<Button type="button" disabled={!canStage} onClick={() => void stage()}>
      {tr('draftStage')}
    </Button>}>
    {loading && <p role="status" className="text-sm text-muted-foreground">{tr('outboundLoading')}</p>}
    {loadError && <p role="alert" className="text-sm text-destructive">{tr('realityTargetsLoadError')}</p>}
    {stale && <p role="alert" className="text-sm text-destructive">{tr('realityTargetsConflict')}</p>}
    {snapshot && !loading && drafts.map(target => <RealityTargetFields key={target.targetIndex}
      bindPreset={dirty || stale ? undefined : onBindPreset}
      target={target} loading={loading} publicKey={publicKeys[target.targetIndex]}
      updateTarget={updateTarget} setPublicKey={value => setPublicKeys(keys => ({ ...keys, [target.targetIndex]: value }))} tr={tr} />)}
    {dirty && !valid && <p role="alert" className="text-xs text-destructive">{tr('realityTargetValidation')}</p>}
    <p className="text-xs text-muted-foreground">{tr('realityTargetApplyHint')}</p>
  </CoreEditorFormDialog>
}

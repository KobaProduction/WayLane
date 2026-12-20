import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'
import { Switch } from '@/shared/ui/switch'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { generateRealityKeyPair, generateRealityShortId } from '@/entities/core-config'
import { $fetch } from '@/shared/api/http'
import {
  applyProtectedRealityTargetDrafts, protectedRealityTargetDrafts, validRealityTargetDrafts,
  type NativeRealityTargetDraft,
} from './native-reality-targets'
import type { RealityListener } from '../../model/blaze/runtime-snapshots'

type ProtectedSnapshot = {
  revision: number
  document: unknown
  sourceText: string
  targets: NativeRealityTargetDraft[]
}


type RealityDialogProps = {
  configId: string
  revision: number
  item: RealityListener
  protectedSnapshot: { revision: number; text: string; document: string } | null
  protectedDraft: string
  onProtectedSnapshot: (revision: number, text: string, document: string) => void
  onProtectedDraftChange: (text: string) => void
  onClose: () => void
  onDirtyChange: (dirty: boolean) => void
}
type Translate = (key: string, values?: Record<string, number | string>) => string
type GuardedRealityProjection = { revision: number; document: unknown }
type ProjectionRequest = Pick<RealityDialogProps, 'revision' | 'protectedSnapshot' | 'protectedDraft' | 'onProtectedSnapshot'> & { url: string; name: string }

function readProjection(request: ProjectionRequest) {
  const { protectedSnapshot, revision, protectedDraft, url } = request
  const shared = protectedSnapshot !== null && protectedSnapshot.revision === revision
  const source = shared
    ? Promise.resolve().then(() => ({ revision, document: JSON.parse(protectedDraft) as unknown }))
    : $fetch<GuardedRealityProjection>(url, { retry: 0 })
  return { shared, source }
}

function persistProjection({ request, result, shared }: { request: ProjectionRequest; result: GuardedRealityProjection; shared: boolean }) {
  if (result.revision !== request.revision) return null
  if (shared && !protectedRealityTargetDrafts(JSON.parse(request.protectedSnapshot?.document ?? 'null'), request.name, false)) return null
  const targets = protectedRealityTargetDrafts(result.document, request.name, shared)
  if (!targets) return null
  const sourceText = shared ? request.protectedDraft : JSON.stringify(result.document, null, 2)
  if (!shared) request.onProtectedSnapshot(result.revision, sourceText, sourceText)
  return { revision: result.revision, document: result.document, sourceText, targets }
}

type RealityLoad = { loading: (value: boolean) => void; failed: (value: boolean) => void; ready: (snapshot: ProtectedSnapshot) => void }

function startRealityLoad(request: ProjectionRequest, handlers: RealityLoad) {
  let cancelled = false
  handlers.loading(true)
  handlers.failed(false)
  const { shared, source } = readProjection(request)
  void source.then(result => {
    if (cancelled) return
    const snapshot = persistProjection({ request, result, shared })
    if (!snapshot) { handlers.failed(true); return }
    handlers.ready(snapshot)
  }).catch(() => {
    if (!cancelled) handlers.failed(true)
  }).finally(() => { if (!cancelled) handlers.loading(false) })
  return () => { cancelled = true }
}

function RealityTargetFields({ target, loading, publicKey, updateTarget, generatePrivateKey, clearPublicKey, tr }: {
  target: NativeRealityTargetDraft; loading: boolean; publicKey?: string; tr: Translate;
  updateTarget: (index: number, update: (target: NativeRealityTargetDraft) => NativeRealityTargetDraft) => void;
  generatePrivateKey: (index: number) => void; clearPublicKey: (index: number) => void;
}) {
  return <fieldset
      className="min-w-0 space-y-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-semibold">
        {tr('realityTargetTitle', { index: target.targetIndex + 1 })}
      </legend>
      <label className="block min-w-0 space-y-1.5 text-sm">
        <span>{tr('realityTargetPrivateKey')}</span>
        <PasswordInput aria-label={tr('realityTargetPrivateKey')} autoComplete="new-password" dir="ltr" maxLength={43}
          value={target.privateKey} disabled={loading} placeholder={tr('realityTargetKeepCurrent')}
          onChange={event => {
            const value = event.target.value.trim()
            updateTarget(target.targetIndex, current => ({ ...current, privateKey: value }))
            clearPublicKey(target.targetIndex)
          }} />
      </label>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={loading}
          onClick={() => generatePrivateKey(target.targetIndex)}>{tr('wgGenerateKey')}</Button>
        {publicKey && <p className="min-w-0 break-all text-xs text-muted-foreground">
          {tr('wgPublicKey')}: <code>{publicKey}</code>
        </p>}
      </div>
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
          {target.shortIds.map((value, index) => <label key={index} className="block min-w-0 space-y-1.5 text-sm">
            <span>{tr('realityTargetShortId', { index: index + 1 })}</span>
            <div className="flex min-w-0 gap-2">
              <Input dir="ltr" maxLength={16} value={value} disabled={loading}
                placeholder={tr('realityTargetKeepCurrent')}
                onChange={event => updateTarget(target.targetIndex, current => ({
                  ...current, shortIds: current.shortIds.map((item, itemIndex) =>
                    itemIndex === index ? event.target.value.trim().toLowerCase() : item),
                }))} />
              <Button type="button" size="sm" variant="outline" disabled={loading}
                onClick={() => updateTarget(target.targetIndex, current => ({
                  ...current, shortIds: current.shortIds.map((item, itemIndex) =>
                    itemIndex === index ? generateRealityShortId() : item),
                }))}>{tr('realityGenerate')}</Button>
            </div>
          </label>)}
        </div>}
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

/** Write-only REALITY target form over the same protected document Draft as Advanced JSON. */
export function BlazeCoreRealityTargetsDialog({
  configId, revision, item, protectedSnapshot, protectedDraft,
  onProtectedSnapshot, onProtectedDraftChange, onClose, onDirtyChange,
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
  const stale = snapshot !== null && (snapshot.revision !== revision || snapshot.sourceText !== protectedDraft)
  const canStage = !loading && !loadError && !!snapshot && dirty && valid && !stale
  const url = '/api/core-configurations/blazecore/' + configId + '/protected-json'

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

  useEffect(() => {
    if (snapshot) return
    return startRealityLoad({ url, name: item.name, revision, protectedSnapshot, protectedDraft, onProtectedSnapshot }, {
      loading: setLoading, failed: setLoadError, ready: next => {
        setSnapshot(next)
        setDrafts(next.targets)
        setPublicKeys({})
      },
    })
  }, [url, item.name, revision, snapshot, protectedSnapshot, protectedDraft, onProtectedSnapshot])

  function clearPublicKey(index: number) {
    setPublicKeys(current => {
      const next = { ...current }
      delete next[index]
      return next
    })
  }

  function updateTarget(targetIndex: number, update: (target: NativeRealityTargetDraft) => NativeRealityTargetDraft) {
    setDrafts(current => current.map(target =>
      target.targetIndex === targetIndex ? update(target) : target))
  }

  function generatePrivateKey(targetIndex: number) {
    if (loading) return
    const pair = generateRealityKeyPair()
    updateTarget(targetIndex, target => ({ ...target, privateKey: pair.privateKey }))
    setPublicKeys(current => ({ ...current, [targetIndex]: pair.publicKey }))
  }

  function stage() {
    if (!canStage || !snapshot) return
    const nextDocument = applyProtectedRealityTargetDrafts(snapshot.document, item.name, drafts)
    if (!nextDocument) {
      toast.error(tr('realityTargetsSaveError'))
      return
    }
    // The global editor owns the entire protected projection. Its single Save
    // performs Backend validation/CAS and preserves unprojected native fields.
    onProtectedDraftChange(JSON.stringify(nextDocument, null, 2))
    toast.success(tr('draftStage'))
    onClose()
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open) onClose() }}
    title={tr('realityTargetsTitle')}
    description={tr('realityTargetsDescription')} showDescription size="lg" inlinePersistValidation={false}
    initialData={snapshot?.targets ?? []} getCurrentData={() => drafts}
    footerExtra={<Button type="button" disabled={!canStage} onClick={stage}>
      {tr('draftStage')}
    </Button>}>
    <p className="text-xs text-muted-foreground">{tr('realityTargetsHint')}</p>
    {loading && <p role="status" className="text-sm text-muted-foreground">{tr('outboundLoading')}</p>}
    {loadError && <p role="alert" className="text-sm text-destructive">{tr('realityTargetsLoadError')}</p>}
    {stale && <p role="alert" className="text-sm text-destructive">{tr('realityTargetsConflict')}</p>}
    {snapshot && !loading && drafts.map(target => <RealityTargetFields key={target.targetIndex}
      target={target} loading={loading} publicKey={publicKeys[target.targetIndex]}
      updateTarget={updateTarget} generatePrivateKey={generatePrivateKey} clearPublicKey={clearPublicKey} tr={tr} />)}
    {dirty && !valid && <p role="alert" className="text-xs text-destructive">{tr('realityTargetValidation')}</p>}
    <p className="text-xs text-muted-foreground">{tr('realityTargetApplyHint')}</p>
  </CoreEditorFormDialog>
}

import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Checkbox } from '@/shared/ui/checkbox'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { generateRealityKeyPair, generateRealityShortId } from '@/entities/core-config'
import type { BlazeInboundChange } from '../../lib/blaze-document-draft'
import {
  initialNativeRealityDraft, nativeRealityRequest, validNativeRealityDraft,
} from './native-reality-fields'

import type { RealityListener } from '../../model/blaze/runtime-snapshots'

type RealityDraft = ReturnType<typeof initialNativeRealityDraft>

function NewRealityCredentials({ draft, setDraft, saving, tr }: {
  draft: RealityDraft
  setDraft: Dispatch<SetStateAction<RealityDraft>>
  saving: boolean
  tr: (key: string) => string
}) {
  function generateKeys() {
    if (saving) return
    const pair = generateRealityKeyPair()
    setDraft(old => ({ ...old, privateKey: pair.privateKey, publicKey: pair.publicKey }))
  }

  return <>
    <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1.5 text-sm"><span>{tr('realitySni')}</span>
            <Input aria-label={tr('realitySni')} dir="ltr" value={draft.sni} disabled={saving}
              onChange={event => setDraft(value => ({ ...value, sni: event.target.value.trim() }))} />
          </label>
          <label className="block space-y-1.5 text-sm"><span>{tr('realityDest')}</span>
            <Input aria-label={tr('realityDest')} dir="ltr" value={draft.destination} disabled={saving}
              onChange={event => setDraft(value => ({ ...value, destination: event.target.value.trim() }))} />
          </label>
        </div>
        <div className="space-y-3 rounded-md border p-3">
          <h3 className="text-sm font-semibold">{tr('realityKeys')}</h3>
          <label className="block space-y-1.5 text-sm"><span>{tr('wgPrivateKey')}</span>
            <PasswordInput aria-label={tr('wgPrivateKey')} autoComplete="new-password" dir="ltr"
              value={draft.privateKey} disabled={saving}
              onChange={event => setDraft(value => ({ ...value, privateKey: event.target.value.trim(), publicKey: '' }))} />
          </label>
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={generateKeys}>
            {tr('wgGenerateKey')}
          </Button>
          {draft.publicKey && <p className="min-w-0 break-all text-xs text-muted-foreground">
            {tr('wgPublicKey')}: <code>{draft.publicKey}</code>
          </p>}
          <label className="block space-y-1.5 text-sm"><span>{tr('realityShortId')}</span>
            <div className="flex min-w-0 gap-2">
              <Input aria-label={tr('realityShortId')} dir="ltr" value={draft.shortId} maxLength={16} disabled={saving}
                onChange={event => setDraft(value => ({ ...value, shortId: event.target.value.trim() }))} />
              <Button type="button" size="sm" variant="outline" disabled={saving}
                onClick={() => setDraft(value => ({ ...value, shortId: generateRealityShortId() }))}>
                {tr('realityGenerate')}
              </Button>
            </div>
          </label>
          {!draft.managed && <label className="block space-y-1.5 text-sm"><span>{tr('realityVlessUuid')}</span>
            <div className="flex min-w-0 gap-2">
              <Input aria-label={tr('realityVlessUuid')} dir="ltr" value={draft.vlessUserId} disabled={saving}
                onChange={event => setDraft(value => ({ ...value, vlessUserId: event.target.value.trim() }))} />
              <Button type="button" size="sm" variant="outline" disabled={saving}
                onClick={() => setDraft(value => ({ ...value, vlessUserId: crypto.randomUUID() }))}>
                {tr('realityGenerate')}
              </Button>
            </div>
          </label>}
        </div>
      </>
}

/** Native REALITY/VLESS uses the editor’s existing X25519/short-ID generators.
 * Existing private keys and destinations are never returned or overwritten. */
export function BlazeCoreRealityDialog({ item, onClose, onStage, onDirtyChange }: {
  item: RealityListener | 'new'
  onClose: () => void
  onStage: (change: BlazeInboundChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t(`coreEditor.blaze.${key}`)
  const [baseline] = useState(() => initialNativeRealityDraft(item))
  const [draft, setDraft] = useState(baseline)
  const [saving, setSaving] = useState(false)
  const isNew = item === 'new'
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const canSave = !saving && validNativeRealityDraft(draft, isNew) && (isNew || dirty)

  async function save() {
    if (!canSave) return
    setSaving(true)
    try {
      const change: BlazeInboundChange = isNew
        ? { operation: 'reality_create', ...nativeRealityRequest(draft, true) }
        : { operation: 'reality_update', name: item.name, ...nativeRealityRequest(draft, false) }
      if (await onStage(change)) {
        toast.success(tr('draftStaged'))
        onClose()
      }
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={tr(isNew ? 'realityNewTitle' : 'realityEditTitle')}
    description={tr('realityDescription')} showDescription size="lg" inlinePersistValidation={false}
    initialData={baseline} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {tr('draftStage')}
    </Button>}>
    <div className="space-y-4">
      <label className="block space-y-1.5 text-sm"><span>{tr('wgName')}</span>
        <Input aria-label={tr('wgName')} value={draft.name} disabled={!isNew || saving} maxLength={128}
          onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} placeholder="edge-reality" />
      </label>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px]">
        <label className="block space-y-1.5 text-sm"><span>{tr('realityBind')}</span>
          <Input aria-label={tr('realityBind')} dir="ltr" value={draft.bindHost} disabled={saving}
            onChange={event => setDraft(value => ({ ...value, bindHost: event.target.value }))} />
        </label>
        <label className="block space-y-1.5 text-sm"><span>{tr('realityPort')}</span>
          <Input aria-label={tr('realityPort')} inputMode="numeric" value={draft.port} disabled={saving}
            onChange={event => setDraft(value => ({ ...value, port: event.target.value }))} />
        </label>
      </div>
      {(isNew || item.target_count === 1) && <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={draft.managed} disabled={saving || (!isNew && baseline.managed)}
          onCheckedChange={value => setDraft(old => ({ ...old, managed: value === true }))} />
        {tr('realityManaged')}
      </label>}
      {!isNew && draft.managed && !baseline.managed && <p role="status" className="text-sm text-destructive">{tr('realityReplaceUuid')}</p>}
      {isNew ? <NewRealityCredentials draft={draft} setDraft={setDraft} saving={saving} tr={tr} /> : <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">{tr('realityProtected')}</p>}
      {!validNativeRealityDraft(draft, isNew) && <p role="status" className="text-xs text-muted-foreground">{tr('realityValidation')}</p>}
      <p className="text-xs text-muted-foreground">{tr('wgNotApplied')}</p>
    </div>
  </CoreEditorFormDialog>
}

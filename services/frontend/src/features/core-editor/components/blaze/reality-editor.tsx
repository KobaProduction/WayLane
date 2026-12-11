import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { generateRealityKeyPair, generateRealityShortId } from '@/lib/xray-generation'
import { $fetch } from '@/service/http'
import {
  initialNativeRealityDraft, nativeRealityRequest, validNativeRealityDraft,
  type RealityListener,
} from './native-reality-fields'

export type { RealityListener } from './native-reality-fields'

/** Native REALITY/VLESS uses PasarGuard's existing X25519/short-ID generators.
 * Existing private keys and destinations are never returned or overwritten. */
export function BlazeCoreRealityDialog({ configId, revision, item, onClose, onSaved, onDirtyChange }: {
  configId: string
  revision: number
  item: RealityListener | 'new'
  onClose: () => void
  onSaved: () => void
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
  const url = `/api/core-configurations/blazecore/${configId}/reality-listeners`

  function generateKeys() {
    if (!isNew || saving) return
    const pair = generateRealityKeyPair()
    setDraft(old => ({ ...old, privateKey: pair.privateKey, publicKey: pair.publicKey }))
  }

  async function save() {
    if (!canSave) return
    setSaving(true)
    try {
      const body = { expected_revision: revision, ...nativeRealityRequest(draft, isNew) }
      if (isNew) await $fetch(url, { method: 'POST', body })
      else await $fetch(`${url}/${encodeURIComponent(item.name)}`, { method: 'PATCH', body })
      toast.success(tr('realitySaved'))
      onClose()
      onSaved()
    } catch (reason) {
      toast.error((reason as { status?: number }).status === 409 ? tr('realityConflict') : tr('realitySaveError'))
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={tr(isNew ? 'realityNewTitle' : 'realityEditTitle')}
    description={tr('realityDescription')} showDescription size="lg" inlinePersistValidation={false}
    initialData={baseline} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {saving ? tr('groupSaving') : tr('routeConfirmSave')}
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
      {isNew ? <>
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
          <label className="block space-y-1.5 text-sm"><span>{tr('realityVlessUuid')}</span>
            <div className="flex min-w-0 gap-2">
              <Input aria-label={tr('realityVlessUuid')} dir="ltr" value={draft.vlessUserId} disabled={saving}
                onChange={event => setDraft(value => ({ ...value, vlessUserId: event.target.value.trim() }))} />
              <Button type="button" size="sm" variant="outline" disabled={saving}
                onClick={() => setDraft(value => ({ ...value, vlessUserId: crypto.randomUUID() }))}>
                {tr('realityGenerate')}
              </Button>
            </div>
          </label>
        </div>
      </> : <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">{tr('realityProtected')}</p>}
      {!validNativeRealityDraft(draft, isNew) && <p role="status" className="text-xs text-muted-foreground">{tr('realityValidation')}</p>}
      <p className="text-xs text-muted-foreground">{tr('wgNotApplied')}</p>
    </div>
  </CoreEditorFormDialog>
}

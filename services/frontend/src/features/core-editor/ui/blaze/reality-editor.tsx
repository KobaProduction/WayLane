import type { Dispatch, SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { Checkbox } from '@/shared/ui/checkbox'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { RealityPrivateKeyField, RealityShortIdField } from '@/entities/core-config'
import type { NativeRealityDraft as RealityDraft } from '../../model/blaze/native-reality-fields'
import type { RealityListener } from '../../model/blaze/runtime-snapshots'

function NewRealityCredentials({ draft, setDraft, saving, tr }: {
  draft: RealityDraft
  setDraft: Dispatch<SetStateAction<RealityDraft>>
  saving: boolean
  tr: (key: string) => string
}) {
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
          <RealityPrivateKeyField label={tr('wgPrivateKey')} generateLabel={tr('wgGenerateKey')}
            value={draft.privateKey} disabled={saving}
            onChange={(privateKey, publicKey) => setDraft(value => ({ ...value, privateKey, publicKey }))} />
          {draft.publicKey && <p className="min-w-0 break-all text-xs text-muted-foreground">
            {tr('wgPublicKey')}: <code>{draft.publicKey}</code>
          </p>}
          <RealityShortIdField label={tr('realityShortId')} generateLabel={tr('realityGenerate')}
            value={draft.shortId} disabled={saving}
            onChange={shortId => setDraft(value => ({ ...value, shortId }))} />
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

export function RealityFields({ item, draft, setDraft, saving }: {
  item?: RealityListener
  draft: RealityDraft
  setDraft: Dispatch<SetStateAction<RealityDraft>>
  saving: boolean
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  return <>
    {(!item || item.target_count === 1) && <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={draft.managed} disabled={saving || !!item?.managed_users}
        onCheckedChange={value => setDraft(old => ({ ...old, managed: value === true }))} />
      {tr('realityManaged')}
    </label>}
    {item && draft.managed && !item.managed_users && <p role="status" className="text-sm text-destructive">{tr('realityReplaceUuid')}</p>}
    {item ? <p className="text-xs text-muted-foreground">{tr('realityProtected')}</p>
      : <NewRealityCredentials draft={draft} setDraft={setDraft} saving={saving} tr={tr} />}
  </>
}

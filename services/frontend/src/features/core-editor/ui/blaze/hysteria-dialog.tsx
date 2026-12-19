import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Checkbox } from '@/shared/ui/checkbox'
import { Label } from '@/shared/ui/label'
import { Textarea } from '@/shared/ui/textarea'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import type { BlazeInboundChange } from '../../lib/blaze-document-draft'
import type { HysteriaListener } from '../../model/blaze/runtime-snapshots'

export function HysteriaDialog({ item, onStage, onClose, onDirtyChange }: {
  item: HysteriaListener | 'new'
  onStage: (change: BlazeInboundChange) => Promise<boolean>
  onClose: () => void
  onDirtyChange: (value: boolean) => void
}) {
  const { t } = useTranslation()
  const udpId = useId()
  const fresh = item === 'new'
  const [initial] = useState(() => ({
    name: fresh ? '' : item.name, address: fresh ? '0.0.0.0:24444' : item.address,
    udp_enabled: fresh || item.udp_enabled, certificate: '', private_key: '', password: '',
  }))
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const port = Number(draft.address.split(':').pop())
  const invalid = !Number.isInteger(port) || port < 1024 || port > 65535 || !draft.address.includes(':')
  const ready = dirty && !saving && !invalid && draft.name.trim() &&
    (!fresh || (draft.password && draft.private_key.trim() && draft.certificate.trim()))
  async function submit() {
    if (!ready) return
    setSaving(true)
    try {
      if (await onStage({ operation: fresh ? 'hysteria2_create' : 'hysteria2_update',
        name: draft.name.trim(), address: draft.address.trim(), udp_enabled: draft.udp_enabled,
        ...(draft.password && { password: draft.password }),
        ...(fresh && { certificate: draft.certificate, private_key: draft.private_key }),
      })) onClose()
    } finally { setSaving(false) }
  }
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!saving && !open) onClose() }}
    title="Hysteria2" description="QUIC · TLS" size="md" inlinePersistValidation={false}
    initialData={initial} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!ready} onClick={() => void submit()}>{t('coreEditor.blaze.draftStage')}</Button>}>
    <fieldset className="space-y-3 text-sm" disabled={saving}>
      <label className="block">{t('coreEditor.blaze.outboundName')}
        <Input disabled={!fresh} maxLength={123} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <label className="block">{t('coreEditor.blaze.inboundAddress')} · IP:UDP
        <Input value={draft.address} aria-invalid={invalid} onChange={e => setDraft({ ...draft, address: e.target.value })} />
        {invalid && <span role="alert" className="text-destructive">UDP 1024–65535</span>}
      </label>
      <label className="block">{t('coreEditor.presentation.password')}
        <Input type="password" autoComplete="new-password" maxLength={255} value={draft.password}
          placeholder={fresh ? '' : t('coreEditor.presentation.keep')} onChange={e => setDraft({ ...draft, password: e.target.value })} />
      </label>
      {fresh && (['certificate', 'private_key'] as const).map(field => <label key={field} className="block">
        {t('coreEditor.presentation.' + field)} · PEM
        <Textarea className="min-h-20 font-mono text-xs"
          dir="ltr" autoComplete="off" spellCheck={false} value={draft[field]}
          onChange={e => setDraft({ ...draft, [field]: e.target.value })} />
      </label>)}
      <div className="flex items-center gap-2">
        <Checkbox id={udpId} checked={draft.udp_enabled} disabled={saving}
          onCheckedChange={checked => setDraft({ ...draft, udp_enabled: checked === true })} />
        <Label htmlFor={udpId}>UDP</Label>
      </div>
    </fieldset>
  </CoreEditorFormDialog>
}

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import type { BlazeEntryChange } from '../../lib/blaze-document-draft'

export function RenameObjectDialog({ name, kind, onStage, onClose }: {
  name: string
  kind: 'listener' | 'group'
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [value, setValue] = useState(name)
  const [busy, setBusy] = useState(false)
  const next = value.trim()
  async function submit() {
    setBusy(true)
    try { if (await onStage({ operation: 'rename_object', kind, name, new_name: next })) onClose() }
    finally { setBusy(false) }
  }
  return <CoreEditorFormDialog isDialogOpen onOpenChange={v => { if (!v && !busy) onClose() }}
    title={t('coreEditor.blaze.renameObject')} description={t('coreEditor.blaze.renameHint')} showDescription
    initialData={name} getCurrentData={() => value} inlinePersistValidation={false} size="md"
    footerExtra={<Button type="button" disabled={busy || !next || next === name} onClick={() => void submit()}>
      {t('coreEditor.blaze.draftStage')}</Button>}>
    <label className="block text-sm">{t('coreEditor.blaze.outboundName')}
      <Input value={value} onChange={event => setValue(event.target.value)} maxLength={128} disabled={busy} /></label>
  </CoreEditorFormDialog>
}

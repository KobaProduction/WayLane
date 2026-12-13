import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { emptyXhttpDraft, validXhttpDraft, type XhttpDraft } from './xhttp-fields'

export type XhttpListener = {
  name: string
  bind_host: string
  port: number
  path: string
  has_private_decryption: boolean
}

function initialXhttpDraft(item: XhttpListener | 'new'): XhttpDraft {
  return item === 'new' ? emptyXhttpDraft : {
    name: item.name, bindHost: item.bind_host, port: String(item.port), path: item.path,
  }
}

/** Native VLESS/XHTTP remains a separate data schema but shares the PasarGuard editor dialog. */
export function BlazeCoreXhttpDialog({ configId, revision, item, onClose, onSaved, onDirtyChange }: {
  configId: string
  revision: number
  item: XhttpListener | 'new'
  onClose: () => void
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const [baseline] = useState(() => initialXhttpDraft(item))
  const [draft, setDraft] = useState<XhttpDraft>(baseline)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  const valid = validXhttpDraft(draft, item === 'new')
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const canSave = !saving && valid && (item === 'new' || dirty)
  const title = item === 'new' ? tr('xhttpNewTitle') : tr('xhttpEditTitle')
  const info = item === 'new' ? tr('xhttpNewInfo') : tr('xhttpEditInfo')
  const decryptionInfo = item === 'new' ? null : item.has_private_decryption
    ? tr('xhttpPrivateDecryptionProtected') : tr('xhttpNoPrivateDecryption')
  const url = `/api/core-configurations/blazecore/${configId}/xhttp-listeners`

  async function save() {
    if (!canSave) return
    setSaving(true)
    try {
      const body = { expected_revision: revision, bind_host: draft.bindHost, port: Number(draft.port), path: draft.path }
      if (item === 'new') await $fetch(url, { method: 'POST', body: { ...body, name: draft.name } })
      else await $fetch(`${url}/${encodeURIComponent(item.name)}`, { method: 'PATCH', body })
      toast.success(tr('xhttpSaved'))
      onClose()
      onSaved()
    } catch (reason) {
      const status = (reason as { status?: number }).status
      toast.error(status === 409 ? tr('xhttpConflict')
        : status === 422 ? tr('xhttpValidation') : tr('xhttpSaveError'))
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={title}
    description={tr('xhttpDescription')}
    showDescription size="md" inlinePersistValidation={false}
    initialData={baseline} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {saving ? tr('xhttpSaving') : tr('xhttpSaveButton')}
    </Button>}>
    <div className="space-y-3">
      <label className="block space-y-1 text-sm"><span>{tr('xhttpName')}</span>
        <Input dir="ltr" maxLength={128} value={draft.name} disabled={saving || item !== 'new'}
          onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} placeholder="private-xhttp" />
      </label>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px]">
        <label className="block space-y-1 text-sm"><span>{tr('xhttpBind')}</span>
          <Input dir="ltr" value={draft.bindHost} disabled={saving}
            onChange={event => setDraft(value => ({ ...value, bindHost: event.target.value }))} placeholder="127.0.0.1" />
        </label>
        <label className="block space-y-1 text-sm"><span>{tr('xhttpPort')}</span>
          <Input dir="ltr" inputMode="numeric" value={draft.port} disabled={saving}
            onChange={event => setDraft(value => ({ ...value, port: event.target.value }))} placeholder="29443" />
        </label>
      </div>
      <label className="block space-y-1 text-sm"><span>{tr('xhttpPath')}</span>
        <Input dir="ltr" value={draft.path} maxLength={256} disabled={saving}
          onChange={event => setDraft(value => ({ ...value, path: event.target.value }))} placeholder="/private-up" />
      </label>
      {!valid && (dirty || item !== 'new') && <p role="alert" className="text-xs text-destructive">{tr('xhttpValidation')}</p>}
      <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">{info}</p>
      {decryptionInfo && <p className="text-xs text-muted-foreground">{decryptionInfo}</p>}
    </div>
  </CoreEditorFormDialog>
}

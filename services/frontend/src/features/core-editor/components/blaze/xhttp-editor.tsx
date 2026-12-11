import { useEffect, useState } from 'react'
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
  const [baseline] = useState(() => initialXhttpDraft(item))
  const [draft, setDraft] = useState<XhttpDraft>(baseline)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const canSave = !saving && validXhttpDraft(draft, item === 'new') && (item === 'new' || dirty)
  const url = `/api/core-configurations/blazecore/${configId}/xhttp-listeners`

  async function save() {
    if (!canSave) return
    setSaving(true)
    try {
      const body = { expected_revision: revision, bind_host: draft.bindHost, port: Number(draft.port), path: draft.path }
      if (item === 'new') await $fetch(url, { method: 'POST', body: { ...body, name: draft.name } })
      else await $fetch(`${url}/${encodeURIComponent(item.name)}`, { method: 'PATCH', body })
      toast.success('Конфигурация XHTTP сохранена. Node не изменён.')
      onClose()
      onSaved()
    } catch { toast.error('Не удалось сохранить XHTTP: проверьте приватный адрес, путь, порт и ревизию.') }
    finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={item === 'new' ? 'Новый VLESS/XHTTP listener' : 'Настроить VLESS/XHTTP'}
    description="Изменения затрагивают только сохранённый документ. Публикация через TLS ingress и применение к Node — отдельные операции."
    showDescription size="md" inlinePersistValidation={false}
    initialData={baseline} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {saving ? 'Сохранение…' : 'Сохранить документ'}
    </Button>}>
    <div className="space-y-3">
      <label className="block space-y-1 text-sm"><span>Имя listener</span>
        <Input maxLength={128} value={draft.name} disabled={saving || item !== 'new'} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} placeholder="private-xhttp" />
      </label>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px]">
        <label className="block space-y-1 text-sm"><span>Частный IPv4 для прослушивания</span>
          <Input value={draft.bindHost} disabled={saving} onChange={event => setDraft(value => ({ ...value, bindHost: event.target.value }))} placeholder="127.0.0.1" />
        </label>
        <label className="block space-y-1 text-sm"><span>TCP-порт</span>
          <Input inputMode="numeric" value={draft.port} disabled={saving} onChange={event => setDraft(value => ({ ...value, port: event.target.value }))} placeholder="29443" />
        </label>
      </div>
      <label className="block space-y-1 text-sm"><span>XHTTP path</span>
        <Input value={draft.path} maxLength={256} disabled={saving} onChange={event => setDraft(value => ({ ...value, path: event.target.value }))} placeholder="/private-up" />
      </label>
      <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
        {item === 'new' ? 'Новый listener использует managed VLESS, decryption: none и DIRECT. Для внешнего доступа нужен отдельно настроенный TLS ingress.' :
          'Текущее VLESS-шифрование и параметры внешней публикации сохраняются без изменений. Приватный ключ не возвращается в браузер.'}
      </p>
    </div>
  </CoreEditorFormDialog>
}

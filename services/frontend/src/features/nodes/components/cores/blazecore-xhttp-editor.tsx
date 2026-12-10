import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { emptyXhttpDraft, validXhttpDraft, type XhttpDraft } from './blazecore-xhttp-fields'

type XhttpListener = {
  name: string
  bind_host: string
  port: number
  path: string
  has_private_decryption: boolean
}
type XhttpDocument = { revision: number; items: XhttpListener[] }

interface XhttpEditorProps {
  configId: string
  sourceRevision: number
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
  onCountChange: (count: number | null) => void
}

export default function BlazeCoreXhttpEditor({ configId, sourceRevision, onSaved, onDirtyChange, onCountChange }: XhttpEditorProps) {
  const [document, setDocument] = useState<XhttpDocument | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [editing, setEditing] = useState<XhttpListener | 'new' | null>(null)
  const [draft, setDraft] = useState<XhttpDraft>(emptyXhttpDraft)
  const [baseline, setBaseline] = useState<XhttpDraft>(emptyXhttpDraft)
  const [saving, setSaving] = useState(false)
  const url = `/api/core-configurations/blazecore/${configId}/xhttp-listeners`
  const refresh = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try { setDocument(await $fetch<XhttpDocument>(url)) }
    catch { setLoadError(true); setDocument(null) }
    finally { setLoading(false) }
  }, [url])

  useEffect(() => { void refresh() }, [refresh, sourceRevision])
  useEffect(() => { onCountChange(document?.items.length ?? null) }, [document, onCountChange])
  useEffect(() => { onDirtyChange(editing !== null && JSON.stringify(draft) !== JSON.stringify(baseline)) },
    [editing, draft, baseline, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false); onCountChange(null) }, [onDirtyChange, onCountChange])

  function openEditor(item: XhttpListener | 'new') {
    const next = item === 'new' ? emptyXhttpDraft : {
      name: item.name, bindHost: item.bind_host, port: String(item.port), path: item.path,
    }
    setEditing(item)
    setDraft(next)
    setBaseline(next)
  }
  const changed = JSON.stringify(draft) !== JSON.stringify(baseline)
  const canSave = !saving && !!document && validXhttpDraft(draft, editing === 'new') && (editing === 'new' || changed)

  async function save() {
    if (!editing || !canSave || !document) return
    setSaving(true)
    try {
      const body = {
        expected_revision: document.revision,
        bind_host: draft.bindHost, port: Number(draft.port), path: draft.path,
      }
      if (editing === 'new') {
        await $fetch(url, { method: 'POST', body: { ...body, name: draft.name } })
      } else {
        await $fetch(`${url}/${encodeURIComponent(editing.name)}`, { method: 'PATCH', body })
      }
      setEditing(null)
      toast.success('XHTTP сохранён в каталоге. Node не изменён.')
      await refresh()
      onSaved()
    } catch { toast.error('Не удалось сохранить XHTTP: проверьте адрес, путь, порт и ревизию документа.') }
    finally { setSaving(false) }
  }

  return <section className="space-y-3" aria-label="Управляемые VLESS/XHTTP listener">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h3 className="font-semibold">VLESS через XHTTP</h3>
        <p className="text-xs text-muted-foreground">Нативный packet-up listener с управляемыми пользователями. Адрес только в частной сети; публичный TLS ingress настраивается отдельно.</p>
      </div>
      <Button size="sm" disabled={loading || loadError || !!editing} onClick={() => openEditor('new')}>Добавить XHTTP</Button>
    </div>
    {loadError && <p role="alert" className="text-sm text-destructive">Не удалось загрузить XHTTP. Обновите страницу и проверьте права доступа.</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">Загрузка XHTTP…</p>}
    {document && !loading && <div className="overflow-hidden rounded-md border">
      {!document.items.length && <p className="p-3 text-sm text-muted-foreground">В документе пока нет управляемых XHTTP listener’ов.</p>}
      {document.items.map(item => <div key={item.name} className="flex flex-wrap items-center justify-between gap-3 border-b p-3 last:border-b-0">
        <div className="min-w-0 space-y-1">
          <div className="break-all text-sm font-medium">{item.name}</div>
          <div className="break-all text-xs text-muted-foreground">{item.bind_host}:{item.port}{item.path} · VLESS {item.has_private_decryption ? '(защищённое шифрование)' : '(decryption: none)'}</div>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => openEditor(item)}>Настроить</Button>
      </div>)}
    </div>}
    <Dialog open={editing !== null} onOpenChange={open => { if (!open && !saving) setEditing(null) }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing === 'new' ? 'Новый VLESS/XHTTP listener' : 'Настроить VLESS/XHTTP'}</DialogTitle>
          <DialogDescription>Изменения затрагивают только сохранённый документ. Применение к Node и публикация через TLS ingress — отдельные операции.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save() }}>
          <label className="block space-y-1 text-sm"><span>Имя listener</span>
            <Input maxLength={128} value={draft.name} disabled={saving || editing !== 'new'} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} placeholder="private-xhttp" />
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
            {editing === 'new' ? 'Новый listener использует VLESS managed-users, decryption: none и DIRECT-выход по умолчанию. Для внешнего доступа необходим отдельный защищённый TLS ingress; публичный адрес здесь не открывается.' :
              'Текущая конфигурация VLESS-шифрования и параметры публичной публикации сохраняются без изменений. Приватный ключ никогда не читается формой.'}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => setEditing(null)}>Отмена</Button>
            <Button type="submit" disabled={!canSave}>{saving ? 'Сохранение…' : 'Сохранить документ'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>
}

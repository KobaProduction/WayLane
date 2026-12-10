import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

type ProxyEntry = { name: string; kind: 'mixed' | 'socks'; address: string; has_credentials: boolean }
type Editor = { id: string; name: string; revision: number; items: ProxyEntry[] }
type Draft = { name: string; kind: 'mixed' | 'socks'; port: string; username: string; password: string }
const emptyDraft: Draft = { name: '', kind: 'mixed', port: '', username: '', password: '' }

export default function BlazeCoreLocalProxyEditor({ configId, onSaved, onDirtyChange, totalListenerCount, additionalEditableCount, sourceRevision }: {
  configId: string
  onSaved: () => void
  onDirtyChange?: (dirty: boolean) => void
  totalListenerCount?: number
  additionalEditableCount?: number | null
  sourceRevision: number
}) {
  const [document, setDocument] = useState<Editor | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [editing, setEditing] = useState<ProxyEntry | 'new' | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [initialDraft, setInitialDraft] = useState<Draft>(emptyDraft)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    onDirtyChange?.(editing !== null && JSON.stringify(draft) !== JSON.stringify(initialDraft))
  }, [editing, draft, initialDraft, onDirtyChange])
  useEffect(() => () => { onDirtyChange?.(false) }, [onDirtyChange])
  const url = `/api/core-configurations/blazecore/${configId}/local-proxies`
  const refresh = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try { setDocument(await $fetch<Editor>(url)) }
    catch { setLoadError(true); setDocument(null) }
    finally { setLoading(false) }
  }, [url])
  useEffect(() => { void refresh() }, [refresh, sourceRevision])

  function openEditor(item: ProxyEntry | 'new') {
    setEditing(item)
    const next = item === 'new' ? emptyDraft : {
      name: item.name, kind: item.kind, port: item.address.split(':').slice(-1)[0] ?? '',
      username: '', password: '',
    }
    setDraft(next)
    setInitialDraft(next)
  }
  const port = Number(draft.port)
  const validPort = /^\d+$/.test(draft.port) && Number.isInteger(port) && port >= 1024 && port <= 65535
  const validAdd = editing === 'new' ? !!draft.name.trim() && !!draft.username && !!draft.password : true
  const canSave = !saving && validPort && validAdd && document !== null

  async function save() {
    if (!editing || !canSave || !document) return
    setSaving(true)
    try {
      if (editing === 'new') {
        await $fetch(url, { method: 'POST', body: {
          expected_revision: document.revision, name: draft.name.trim(), kind: draft.kind,
          port, username: draft.username, password: draft.password,
        } })
      } else {
        await $fetch(`${url}/${encodeURIComponent(editing.name)}`, { method: 'PATCH', body: {
          expected_revision: document.revision, port,
          ...(draft.username ? { username: draft.username } : {}),
          ...(draft.password ? { password: draft.password } : {}),
        } })
      }
      setEditing(null)
      setDraft(emptyDraft)
      toast.success('Сохранено в каталоге. Сервер не перезапускался.')
      await refresh()
      onSaved()
    } catch { toast.error('Не удалось сохранить: проверьте поля и ревизию, затем обновите документ.') }
    finally { setSaving(false) }
  }

  return <section className="space-y-3" aria-label="Редактор локальных прокси BlazeCore">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="font-semibold">Локальные inbound</h3>
        <p className="text-xs text-muted-foreground">Локальные Mixed/SOCKS с авторизацией. Секреты не читаются из Backend; пустые поля сохраняют прежний логин и пароль.</p>
      </div>
      <Button variant="outline" size="sm" disabled={loading || editing !== null} onClick={() => void refresh()}>Обновить соединения</Button>
    </div>
    {loadError && <p role="alert" className="text-sm text-destructive">Не удалось загрузить документ или нет прав редактирования.</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">Загрузка…</p>}
    {document && !loading && <>
      {additionalEditableCount !== null && additionalEditableCount !== undefined &&
        (totalListenerCount ?? document.items.length) > document.items.length + additionalEditableCount &&
        <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          Другие протоколы сохранены в документе, но пока недоступны для редактирования в этих формах.
        </p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-muted-foreground">Ревизия v{document.revision} · только сохранённый документ, без применения к Node.</span>
        <Button size="sm" onClick={() => openEditor('new')}>Добавить Mixed/SOCKS inbound</Button>
      </div>
      {document.items.length === 0 && <p className="text-sm text-muted-foreground">Локальных Mixed/SOCKS inbound пока нет.</p>}
      {document.items.length > 0 && <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm">
        <thead className="border-b bg-muted/40"><tr><th scope="col" className="px-3 py-2 text-start">Имя</th>
          <th scope="col" className="px-3 py-2 text-start">Протокол</th>
          <th scope="col" className="px-3 py-2 text-start">Адрес</th>
          <th scope="col" className="px-3 py-2 text-start">Авторизация</th>
          <th scope="col" className="px-3 py-2 text-start">Действия</th></tr></thead>
        <tbody>{document.items.map(item => <tr key={item.name} className="border-b last:border-b-0">
          <td className="px-3 py-2">{item.name}</td><td className="px-3 py-2 uppercase">{item.kind}</td>
          <td className="px-3 py-2 font-mono tabular-nums">{item.address}</td>
          <td className="px-3 py-2">{item.has_credentials ? 'Настроена' : 'Нет'}</td>
          <td className="px-3 py-2"><Button size="sm" variant="outline" onClick={() => openEditor(item)}>Изменить</Button></td>
        </tr>)}</tbody>
      </table></div>}
    </>}
    <Dialog open={editing !== null} onOpenChange={open => { if (!open && !saving) setEditing(null) }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing === 'new' ? 'Новый локальный прокси BlazeCore' : 'Редактировать Mixed/SOCKS'}</DialogTitle>
          <DialogDescription>Изменения попадут только в сохранённый документ. Применение на Node — отдельная операция.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="block space-y-1 text-sm"><span>Имя inbound</span>
            <Input value={draft.name} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} maxLength={128} disabled={editing !== 'new' || saving}/>
          </label>
          <label className="block space-y-1 text-sm"><span>Протокол</span>
            <select className="h-9 w-full rounded-md border bg-background px-2" value={draft.kind} disabled={editing !== 'new' || saving}
              onChange={event => setDraft(value => ({ ...value, kind: event.target.value as 'mixed' | 'socks' }))}>
              <option value="mixed">Mixed (HTTP + SOCKS5)</option><option value="socks">SOCKS5</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm"><span>TCP-порт на loopback</span>
            <Input inputMode="numeric" value={draft.port} onChange={event => setDraft(value => ({ ...value, port: event.target.value }))} disabled={saving}/>
          </label>
          <label className="block space-y-1 text-sm"><span>Логин {editing === 'new' ? '' : '(пусто — без изменения)'}</span>
            <Input autoComplete="off" value={draft.username} onChange={event => setDraft(value => ({ ...value, username: event.target.value }))} disabled={saving}/>
          </label>
          <label className="block space-y-1 text-sm"><span>Пароль {editing === 'new' ? '' : '(пусто — без изменения)'}</span>
            <Input type="password" autoComplete="new-password" value={draft.password}
              onChange={event => setDraft(value => ({ ...value, password: event.target.value }))} disabled={saving}/>
          </label>
          {editing === 'new' && <p className="text-xs text-muted-foreground">Новый inbound доступен только на 127.0.0.1 и по умолчанию направляет трафик DIRECT. Для выхода через другую страну нужна отдельная настройка маршрутизации.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => setEditing(null)}>Отмена</Button>
          <Button disabled={!canSave} onClick={() => void save()}>{saving ? 'Сохранение…' : 'Сохранить документ'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
}

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'

export type ProxyEntry = { name: string; kind: 'mixed' | 'socks'; address: string; has_credentials: boolean }
type Draft = { name: string; kind: ProxyEntry['kind']; port: string; username: string; password: string }

function initialProxyDraft(item: ProxyEntry | 'new', kind: ProxyEntry['kind']): Draft {
  return item === 'new'
    ? { name: '', kind, port: '', username: '', password: '' }
    : { name: item.name, kind: item.kind, port: item.address.split(':').slice(-1)[0] ?? '', username: '', password: '' }
}

/** Auth fields are write-only. The enclosing PasarGuard editor owns loading, table and revision. */
export function BlazeCoreLocalProxyDialog({ configId, revision, item, kind = 'mixed', onClose, onSaved, onDirtyChange }: {
  configId: string
  revision: number
  item: ProxyEntry | 'new'
  kind?: ProxyEntry['kind']
  onClose: () => void
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const [initialDraft] = useState(() => initialProxyDraft(item, kind))
  const [draft, setDraft] = useState<Draft>(initialDraft)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initialDraft)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const port = Number(draft.port)
  const validPort = /^\d+$/.test(draft.port) && Number.isInteger(port) && port >= 1024 && port <= 65535
  const validNew = item === 'new' ? !!draft.name.trim() && !!draft.username && !!draft.password : true
  const canSave = !saving && validPort && validNew && (item === 'new' || dirty)
  const url = `/api/core-configurations/blazecore/${configId}/local-proxies`

  async function save() {
    if (!canSave) return
    setSaving(true)
    try {
      if (item === 'new') {
        await $fetch(url, { method: 'POST', body: {
          expected_revision: revision, name: draft.name.trim(), kind: draft.kind,
          port, username: draft.username, password: draft.password,
        } })
      } else {
        await $fetch(`${url}/${encodeURIComponent(item.name)}`, { method: 'PATCH', body: {
          expected_revision: revision, port,
          ...(draft.username ? { username: draft.username } : {}),
          ...(draft.password ? { password: draft.password } : {}),
        } })
      }
      toast.success('Конфигурация сохранена. Node не перезапускался.')
      onClose()
      onSaved()
    } catch { toast.error('Не удалось сохранить Mixed/SOCKS. Проверьте поля и актуальность ревизии.') }
    finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={item === 'new' ? 'Новый локальный inbound' : 'Редактировать Mixed/SOCKS'}
    description="Изменения затрагивают только сохранённый документ. Применение к Node — отдельная операция."
    showDescription size="md" inlinePersistValidation={false}
    initialData={initialDraft} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {saving ? 'Сохранение…' : 'Сохранить документ'}
    </Button>}>
    <div className="space-y-3">
      <label className="block space-y-1 text-sm"><span>Имя inbound</span>
        <Input value={draft.name} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))}
          maxLength={128} disabled={item !== 'new' || saving} />
      </label>
      <label className="block space-y-1 text-sm"><span>Протокол</span>
        <select className="h-9 w-full rounded-md border bg-background px-2" value={draft.kind} disabled={item !== 'new' || saving}
          onChange={event => setDraft(value => ({ ...value, kind: event.target.value as ProxyEntry['kind'] }))}>
          <option value="mixed">Mixed (HTTP + SOCKS5)</option><option value="socks">SOCKS5</option>
        </select>
      </label>
      <label className="block space-y-1 text-sm"><span>TCP-порт на loopback</span>
        <Input inputMode="numeric" value={draft.port} onChange={event => setDraft(value => ({ ...value, port: event.target.value }))} disabled={saving} />
      </label>
      <label className="block space-y-1 text-sm"><span>Логин {item === 'new' ? '' : '(пусто — без изменения)'}</span>
        <Input autoComplete="off" maxLength={255} value={draft.username} onChange={event => setDraft(value => ({ ...value, username: event.target.value }))} disabled={saving} />
      </label>
      <label className="block space-y-1 text-sm"><span>Пароль {item === 'new' ? '' : '(пусто — без изменения)'}</span>
        <Input type="password" autoComplete="new-password" maxLength={255} value={draft.password}
          onChange={event => setDraft(value => ({ ...value, password: event.target.value }))} disabled={saving} />
      </label>
      {item === 'new' && <p className="text-xs text-muted-foreground">
        Локальный inbound доступен только на 127.0.0.1 и направляет трафик DIRECT. Отдельная маршрутизация требуется для другого выхода.
      </p>}
    </div>
  </CoreEditorFormDialog>
}

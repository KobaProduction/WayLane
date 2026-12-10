import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import BlazeCoreLocalProxyEditor from './blazecore-local-proxy-editor'
import { toast } from 'sonner'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'

type Saved = {
  id: string
  name: string
  revision: number
  native_summary: { listener_count?: number; names?: string[] }
  updated_at: string
}
type NodeChoice = { node_uuid: string; display_name: string; status: string }
type Assignment = {
  node_uuid: string
  display_name: string
  source_config_revision: number
  profile_revision: number
  applied_revision: number
  status: string
}
type DocumentAction = { kind: 'copy' | 'delete'; item: Saved }
const library = '/api/core-configurations/blazecore'

/** A document catalog, not a second editor attached to a runtime Node. */
export default function BlazeCoreSavedCatalog() {
  const { admin } = useAdmin()
  const canCreate = hasPermission(admin, 'cores', 'create')
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const canCopy = canCreate && hasPermission(admin, 'cores', 'read')
  const canDelete = hasPermission(admin, 'cores', 'delete')
  const canCapture = canCreate && canReadNodes
  const [items, setItems] = useState<Saved[]>([])
  const [nodes, setNodes] = useState<NodeChoice[]>([])
  const [nodeId, setNodeId] = useState('')
  const [name, setName] = useState('')
  const [newName, setNewName] = useState('')
  const [searchParams, setSearchParams] = useSearchParams()
  const selectedConfigId = searchParams.get('config')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const [action, setAction] = useState<DocumentAction | null>(null)
  const [copyName, setCopyName] = useState('')
  const [usageId, setUsageId] = useState<string | null>(null)
  const [usageRows, setUsageRows] = useState<Assignment[]>([])
  const [usageLoading, setUsageLoading] = useState(false)
  const [usageError, setUsageError] = useState(false)
  const load = useCallback(async () => {
    setLoading(true)
    setError(false)
    try {
      const [configs, available] = await Promise.all([
        $fetch<{ items: Saved[] }>(library),
        canCapture ? $fetch<{ nodes: NodeChoice[] }>('/api/node-registry/nodes') : Promise.resolve({ nodes: [] }),
      ])
      setItems(configs.items)
      setNodes(available.nodes.filter(node => node.status === 'approved'))
    } catch { setError(true) }
    finally { setLoading(false) }
  }, [canCapture])
  useEffect(() => { void load() }, [load])

  async function createBlank() {
    if (!canCreate || !newName.trim() || saving) return
    setSaving(true)
    try {
      const created = await $fetch<{ id: string }>(library, { method: 'POST', body: { name: newName.trim() } })
      setNewName('')
      toast.success('Создан отдельный документ BlazeCore. Node не изменён.')
      await load()
      chooseConfig(created.id)
    } catch { toast.error('Не удалось создать документ — проверьте уникальность имени.') }
    finally { setSaving(false) }
  }
  function chooseConfig(id: string | null) {
    const next = new URLSearchParams(searchParams)
    if (id) next.set('config', id)
    else next.delete('config')
    setSearchParams(next)
  }
  async function capture() {
    if (!canCapture || !nodeId || !name.trim() || saving) return
    setSaving(true)
    try {
      await $fetch(library + '/from-node', {
        method: 'POST', body: { node_uuid: nodeId, name: name.trim() },
      })
      setName('')
      toast.success('Конфигурация сохранена отдельно от сервера')
      await load()
    } catch { toast.error('Не удалось сохранить конфигурацию: проверьте состояние Node и уникальность имени') }
    finally { setSaving(false) }
  }
  function startAction(kind: DocumentAction['kind'], item: Saved) {
    setAction({ kind, item })
    setCopyName(kind === 'copy' ? `${item.name} — копия` : '')
  }
  async function performAction() {
    if (!action || saving) return
    const { item, kind } = action
    if (kind === 'copy' && !copyName.trim()) return
    setSaving(true)
    try {
      if (kind === 'copy') {
        const result = await $fetch<{ id: string }>(`${library}/${item.id}/copy`, {
          method: 'POST', body: { expected_revision: item.revision, name: copyName.trim() },
        })
        toast.success('Создана отдельная копия. Node не изменён.')
        await load()
        chooseConfig(result.id)
      } else {
        await $fetch(`${library}/${item.id}?expected_revision=${item.revision}`, { method: 'DELETE' })
        toast.success('Неиспользуемый документ удалён. Node не изменён.')
        if (selectedConfigId === item.id) chooseConfig(null)
        if (usageId === item.id) setUsageId(null)
        await load()
      }
      setAction(null)
    } catch {
      toast.error(kind === 'delete'
        ? 'Нельзя удалить назначенный или изменённый документ. Проверьте использования и ревизию.'
        : 'Не удалось создать копию. Проверьте имя и ревизию исходного документа.')
    } finally { setSaving(false) }
  }
  async function inspectAssignments(item: Saved) {
    if (!canReadNodes || usageLoading) return
    if (usageId === item.id) { setUsageId(null); return }
    setUsageId(item.id)
    setUsageLoading(true)
    setUsageError(false)
    setUsageRows([])
    try {
      const response = await $fetch<{ items: Assignment[] }>(`${library}/${item.id}/assignments`)
      setUsageRows(response.items)
    } catch { setUsageError(true) }
    finally { setUsageLoading(false) }
  }
  return <section className="space-y-4" aria-label="Каталог конфигураций BlazeCore">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold">Конфигурации BlazeCore</h2>
        <p className="text-sm text-muted-foreground">Зашифрованные документы отдельно от серверов. Сохранение не перезапускает ядро.</p>
      </div>
      <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}>Обновить</Button>
    </div>
    {canCreate && <div className="space-y-3 rounded-lg border p-3">
      <div className="font-medium">Создать новую конфигурацию BlazeCore</div>
      <p className="text-xs text-muted-foreground">Создайте независимый документ, затем добавляйте Mixed/SOCKS inbound в редакторе. Другие протоколы будут расширяться отдельно.</p>
      <div className="flex flex-wrap gap-2">
        <label className="min-w-0 flex-1 space-y-1 text-sm"><span>Имя новой конфигурации</span>
          <Input maxLength={128} value={newName} disabled={saving} onChange={event => setNewName(event.target.value)} placeholder="Название BlazeCore документа"/>
        </label>
        <Button className="self-end" disabled={!newName.trim() || saving || loading} onClick={() => void createBlank()}>Создать документ</Button>
      </div>
    </div>}
    {canCapture && <div className="space-y-3 rounded-lg border p-3">
      <div className="font-medium">Сохранить текущую конфигурацию сервера в каталог</div>
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end">
        <label className="block space-y-1 text-sm"><span>Сервер-источник</span>
          <select className="h-9 w-full rounded-md border bg-background px-2" value={nodeId} onChange={event => setNodeId(event.target.value)} disabled={saving}>
            <option value="">Выберите сервер</option>
            {nodes.map(node => <option key={node.node_uuid} value={node.node_uuid}>{node.display_name}</option>)}
          </select>
        </label>
        <label className="block space-y-1 text-sm"><span>Имя конфигурации</span>
          <Input maxLength={128} value={name} onChange={event => setName(event.target.value)} disabled={saving} placeholder="Например, Основной BlazeCore" />
        </label>
        <Button onClick={() => void capture()} disabled={!nodeId || !name.trim() || saving || loading}>Сохранить отдельно</Button>
      </div>
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">Не удалось загрузить каталог. Повторите запрос.</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">Загрузка конфигураций…</p>}
    {!loading && !error && items.length === 0 && <p className="rounded-md border p-4 text-sm text-muted-foreground">Сохранённых конфигураций BlazeCore пока нет. Создайте новый документ или сохраните применённый профиль Node.</p>}
    {!loading && !error && items.length > 0 && <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-start text-sm"><thead className="border-b bg-muted/40"><tr>
        <th scope="col" className="px-3 py-2 text-start">Имя</th>
        <th scope="col" className="px-3 py-2 text-start">Движок</th>
        <th scope="col" className="px-3 py-2 text-start">Ревизия</th>
        <th scope="col" className="px-3 py-2 text-start">Listener’ы</th>
        <th scope="col" className="px-3 py-2 text-start">Использование</th>
      </tr></thead><tbody>
        {items.map(item => <tr key={item.id} className="border-b last:border-b-0">
          <td className="px-3 py-2 font-medium">{item.name}</td>
          <td className="px-3 py-2">BlazeCore</td>
          <td className="px-3 py-2 tabular-nums">{item.revision}</td>
          <td className="px-3 py-2 tabular-nums">{item.native_summary?.listener_count ?? 0}</td>
          <td className="px-3 py-2"><div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => chooseConfig(item.id)} disabled={loading}>Редактировать</Button>
            {canReadNodes && <Button size="sm" variant="outline" disabled={usageLoading} onClick={() => void inspectAssignments(item)}>Где используется</Button>}
            {canCopy && <Button size="sm" variant="outline" disabled={saving} onClick={() => startAction('copy', item)}>Копировать</Button>}
            {canDelete && <Button size="sm" variant="ghost" disabled={saving} onClick={() => startAction('delete', item)}>Удалить</Button>}
            {canReadNodes && <Link className="text-primary underline-offset-2 hover:underline" to="/nodes">Назначить</Link>}
          </div></td>
        </tr>)}
      </tbody></table>
    </div>}
    {usageId && <div className="space-y-2 rounded-md border p-3" aria-label="Использование конфигурации">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">Назначения: {items.find(item => item.id === usageId)?.name ?? 'BlazeCore'}</h3>
        <Button size="sm" variant="ghost" onClick={() => setUsageId(null)}>Закрыть</Button>
      </div>
      {usageLoading && <p role="status" className="text-sm text-muted-foreground">Загрузка назначений…</p>}
      {usageError && <p role="alert" className="text-sm text-destructive">Не удалось загрузить назначения.</p>}
      {!usageLoading && !usageError && usageRows.length === 0 && <p className="text-sm text-muted-foreground">Документ ещё не назначен ни одному Node.</p>}
      {!usageLoading && !usageError && usageRows.map(assignment =>
        <div key={assignment.node_uuid} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm">
          <Link className="text-primary hover:underline" to={`/nodes/registry/${assignment.node_uuid}`}>{assignment.display_name}</Link>
          <span className="text-muted-foreground">Документ v{assignment.source_config_revision} · Node {assignment.applied_revision}/{assignment.profile_revision} · {assignment.status}</span>
        </div>)}
    </div>}
    {selectedConfigId && items.some(item => item.id === selectedConfigId) && <div className="space-y-2">
      <div className="flex justify-end"><Button variant="ghost" size="sm" onClick={() => chooseConfig(null)}>Закрыть редактор</Button></div>
      <BlazeCoreLocalProxyEditor key={selectedConfigId} configId={selectedConfigId} onSaved={() => void load()} />
    </div>}
    <Dialog open={action !== null} onOpenChange={open => { if (!open && !saving) setAction(null) }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{action?.kind === 'delete' ? 'Удалить сохранённую конфигурацию?' : 'Создать копию конфигурации'}</DialogTitle>
          <DialogDescription>
            {action?.kind === 'delete'
              ? 'Удаление возможно только для документа, не назначенного ни одному Node. Работающие профили и секреты Node не изменяются.'
              : 'Зашифрованные настройки копируются в новый независимый документ без применения к Node.'}
          </DialogDescription>
        </DialogHeader>
        {action?.kind === 'copy' && <label className="block space-y-1 text-sm"><span>Имя копии</span>
          <Input maxLength={128} value={copyName} disabled={saving} onChange={event => setCopyName(event.target.value)} />
        </label>}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => setAction(null)}>Отмена</Button>
          <Button variant={action?.kind === 'delete' ? 'destructive' : 'default'}
            disabled={saving || (action?.kind === 'copy' && !copyName.trim())} onClick={() => void performAction()}>
            {saving ? 'Выполняется…' : action?.kind === 'delete' ? 'Удалить документ' : 'Создать копию'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { Plus, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { BlazeCoreEgressPaths } from './blazecore-egress-paths'
import type { NativeGroup, NativeRoutingGraph } from '@/features/core-editor/components/blaze/routing-links'
import { $fetch } from '@/service/http'
import type { NativeTemplateType } from '@/features/nodes/components/native-editor-templates'

/** Native client groups occupy the same Outbounds workspace as PasarGuard Xray. */
export function BlazeCoreOutboundsSection({ configId, sourceRevision, canEdit, onCreateTemplate, onNavigateRouting, onDirtyChange, onSaved }: {
  configId: string
  sourceRevision: number
  canEdit: boolean
  onCreateTemplate: (template: NativeTemplateType) => void
  onNavigateRouting: () => void
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
}) {
  const [graph, setGraph] = useState<NativeRoutingGraph | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<NativeGroup | null>(null)
  const [strategy, setStrategy] = useState<'selector' | 'round-robin'>('round-robin')
  const [defaultMember, setDefaultMember] = useState('')
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const sequence = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++sequence.current
    setLoading(true)
    setError(false)
    try {
      const result = await $fetch<NativeRoutingGraph>(`/api/core-configurations/blazecore/${configId}/routing-links`, { retry: 0 })
      if (request === sequence.current) setGraph(result)
    } catch { if (request === sequence.current) { setError(true); setGraph(null) } }
    finally { if (request === sequence.current) setLoading(false) }
  }, [configId])

  useEffect(() => { void refresh(); return () => { sequence.current += 1 } }, [refresh, sourceRevision])
  const dirty = editing !== null && (strategy !== editing.strategy ||
    (strategy === 'selector' && defaultMember !== (editing.default ?? '')))
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const usage = useMemo(() => new Map((graph?.groups ?? []).map(group => [group.name,
    graph?.inbounds.filter(item => item.group_name === group.name).length ?? 0])), [graph])
  const columns = useMemo((): ColumnDef<NativeGroup, unknown>[] => [
    { accessorKey: 'name', header: tr('outboundName'), cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span> },
    { accessorKey: 'strategy', header: tr('outboundStrategy'), cell: ({ row }) => <span className="break-words text-xs">{row.original.strategy}</span> },
    { id: 'protocols', header: tr('outboundProtocols'), cell: ({ row }) => <div className="flex min-w-0 flex-wrap gap-1">
      {row.original.protocols.length ? row.original.protocols.map(p => <Badge key={p} variant="outline">{p.toUpperCase()}</Badge>)
        : <span className="text-xs text-muted-foreground">{tr('outboundNativeChain')}</span>}
    </div> },
    { id: 'used', header: tr('outboundUsed'), cell: ({ row }) => String(usage.get(row.original.name) ?? 0) },
  ], [usage, t])
  const selectedGroup = graph?.groups.find(group => group.name === selected)

  function openGroup(item: NativeGroup) {
    setSelected(item.name)
    if (!canEdit || !item.editable_policy) return
    setStrategy(item.strategy === 'selector' ? 'selector' : 'round-robin')
    setDefaultMember(item.default ?? '')
    setEditing(item)
  }
  const validPolicy = strategy === 'round-robin' ||
    !!(editing?.members.length && editing.members.includes(defaultMember))
  const canSave = canEdit && !pending && !!editing && graph?.revision === sourceRevision && dirty && validPolicy

  async function savePolicy() {
    setConfirm(false)
    if (!canSave || !editing) return
    setPending(true)
    try {
      await $fetch(`/api/core-configurations/blazecore/${configId}/egress-groups/${encodeURIComponent(editing.name)}/policy`, {
        method: 'PATCH', body: {
          expected_revision: sourceRevision, strategy,
          ...(strategy === 'selector' ? { default: defaultMember } : {}),
        },
      })
      setEditing(null)
      toast.success(tr('groupSaved'))
      await refresh()
      onSaved()
    } catch { toast.error(tr('groupSaveFailed')) }
    finally { setPending(false) }
  }

  return <section className="min-w-0 space-y-3" aria-label={tr('outboundTitle')}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{tr('outboundTitle')}</h2>
        <p className="max-w-3xl text-xs text-muted-foreground">{tr('outboundDescription')}</p>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void refresh()}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tr('outboundReload')}
      </Button>
    </div>
    {loading && <p role="status" className="text-sm text-muted-foreground">{tr('outboundLoading')}</p>}
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{tr('outboundLoadError')}</p>}
    {graph && !loading && <>
      <CoreEditorDataTable columns={columns} data={graph.groups} enableSelection={false}
        getRowId={group => group.name} getSearchableText={group => `${group.name} ${group.strategy} ${group.protocols.join(' ')}`}
        onRowClick={openGroup} canEditRow={group => canEdit && group.editable_policy}
        emptyLabel={tr('outboundEmpty')}
        searchPlaceholder={tr('outboundSearch')}
        toolbarActions={canEdit ? <DropdownMenu>
          <DropdownMenuTrigger asChild><Button type="button" size="sm"><Plus className="me-2 size-4" aria-hidden />{tr('outboundAdd')}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onCreateTemplate('wireguard-client')}>WireGuard · client</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('amneziawg-client')}>AmneziaWG · client</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('round-robin')}>Round-robin · group</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('selector')}>Selector · group</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('multi-hop')}>Multi-hop · chain</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu> : undefined}
      />
      {selectedGroup && !editing && <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-3">
        <div className="space-y-1 text-sm">
          <h3 className="break-all font-medium">{selectedGroup.name}</h3>
          <p className="text-xs text-muted-foreground">{selectedGroup.strategy} · {selectedGroup.protocols.join(' → ') || 'Native'} · {tr('outboundUsedBy', { count: usage.get(selectedGroup.name) ?? 0 })}</p>
        </div>
        <Button variant="outline" size="sm" type="button" onClick={onNavigateRouting}>{tr('outboundRouting')}</Button>
      </div>}
      {selectedGroup && !editing && <BlazeCoreEgressPaths group={selectedGroup} />}
      {graph.revision !== sourceRevision && <p role="status" className="text-xs text-muted-foreground">Документ обновился. Перезагрузите его перед новым изменением.</p>}
    </>}
    {editing && <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) setEditing(null) }}
      title={tr('groupEditTitle')} description={tr('groupEditDescription')} showDescription
      initialData={{ strategy: editing.strategy, default: editing.default ?? '' }}
      getCurrentData={() => ({ strategy, default: strategy === 'selector' ? defaultMember : '' })}
      inlinePersistValidation={false}
      footerExtra={<Button type="button" size="sm" disabled={!canSave} onClick={() => setConfirm(true)}>
        {pending ? tr('groupSaving') : tr('groupSave')}
      </Button>}>
      <div className="space-y-3">
        <label className="block space-y-2 text-sm"><span>{tr('groupStrategy')}</span>
          <Select value={strategy} disabled={pending} onValueChange={value => setStrategy(value as 'round-robin' | 'selector')}>
            <SelectTrigger aria-label={tr('groupStrategy')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="round-robin">Round-robin</SelectItem>
              <SelectItem value="selector" disabled={!editing.members.length}>Selector</SelectItem>
            </SelectContent>
          </Select>
        </label>
        {strategy === 'selector' && <label className="block space-y-2 text-sm"><span>{tr('groupDefault')}</span>
          <Select value={defaultMember} disabled={pending || !editing.members.length} onValueChange={setDefaultMember}>
            <SelectTrigger aria-label={tr('groupDefault')}><SelectValue placeholder={tr('groupSelectDefault')} /></SelectTrigger>
            <SelectContent>{editing.members.map(member => <SelectItem key={member} value={member}>{member}</SelectItem>)}</SelectContent>
          </Select>
        </label>}
        <p className="text-xs text-muted-foreground">{tr('groupCredentialsProtected')}</p>
      </div>
    </CoreEditorFormDialog>}
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('groupConfirmTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('groupConfirmDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{tr('groupCancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!canSave} onClick={event => { event.preventDefault(); void savePolicy() }}>
          {tr('groupSave')}
        </AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}

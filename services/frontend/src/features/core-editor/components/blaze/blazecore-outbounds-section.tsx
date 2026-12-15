import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { Eye, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { BlazeCoreEgressPaths } from './blazecore-egress-paths'
import { BlazeCoreAntiDpiSection, type NativeAntiDpiOverview } from './blazecore-anti-dpi-section'
import { NativeEntryRemoveDialog } from './native-entry-remove-dialog'
import { BlazeCoreEgressEditor } from './blazecore-egress-editor'
import type { NativeEgressProtocol } from './native-egress-fields'
import { BlazeCoreEgressHopDialog, type NativeHopSelection } from './blazecore-egress-hop-dialog'
import type { NativeGroup, NativeRoutingGraph } from '@/features/core-editor/components/blaze/routing-links'
import { $fetch } from '@/service/http'
import type { BlazeAntiDpiChange, BlazeEgressChange, BlazeGroupChange, BlazeNativeEntryChange } from '@/features/core-editor/kit/blaze-document-draft'
import type { NativeTemplateType } from '@/features/nodes/components/native-editor-templates'

type EgressCapabilities = {
  protocols: NativeEgressProtocol[]
  max_hops: number
  max_group_paths: number
  runtime_state: 'not_queued'
}
type CreateState = {
  groupName?: string
  pathName?: string
  insertPosition?: number
  protocol: NativeEgressProtocol
  awg?: boolean
}
type PathToRemove = { groupName: string; pathName: string }
type HopTopologyAction =
  | { kind: 'move'; groupName: string; pathName: string; fromIndex: number; toIndex: number }
  | { kind: 'remove'; groupName: string; pathName: string; hopIndex: number }

/** Native client groups occupy the same Outbounds workspace as PasarGuard Xray. */
export function BlazeCoreOutboundsSection({ configId, sourceRevision, canEdit, disableImmediateWrites, disableStaging,
  draftGraph, draftAntiDpi, stagedGroupPolicies, onStageGroupPolicy, onStageEntryRemove, onStageEgress, onStageAntiDpi, onCreateTemplate,
  onNavigateRouting, onNavigatePresets, onDirtyChange }: {
  configId: string
  sourceRevision: number
  canEdit: boolean
  disableImmediateWrites: boolean
  disableStaging: boolean
  draftGraph: NativeRoutingGraph | null
  draftAntiDpi: NativeAntiDpiOverview | null
  onStageAntiDpi: (change: BlazeAntiDpiChange) => Promise<boolean>
  onStageEntryRemove: (change: BlazeNativeEntryChange) => Promise<boolean>
  onStageEgress: (change: BlazeEgressChange) => Promise<boolean>
  stagedGroupPolicies: Record<string, BlazeGroupChange>
  onStageGroupPolicy: (change: BlazeGroupChange, savedPolicy: { strategy: string; default: string | null }) => Promise<boolean>
  onCreateTemplate: (template: NativeTemplateType) => void
  onNavigateRouting: () => void
  onNavigatePresets: (groupName: string, pathName: string, hopIndex: number,
                      field: 'wg.private_key' | 'reality.public_key') => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const [savedGraph, setSavedGraph] = useState<NativeRoutingGraph | null>(null)
  const graph = useMemo(() => draftGraph ?? (savedGraph && ({
    ...savedGraph, groups: savedGraph.groups.map(group => {
      const staged = stagedGroupPolicies[group.name]
      return staged ? { ...group, strategy: staged.strategy, default: staged.default } : group
    }),
  })), [draftGraph, savedGraph, stagedGroupPolicies])
  const directEdit = canEdit && !disableImmediateWrites
  const canStage = canEdit && !disableStaging
  const [capabilities, setCapabilities] = useState<EgressCapabilities | null>(null)
  const [creating, setCreating] = useState<CreateState | null>(null)
  const [formDirty, setFormDirty] = useState(false)
  const [removePath, setRemovePath] = useState<PathToRemove | null>(null)
  const [removeGroup, setRemoveGroup] = useState<string | null>(null)
  const [hopAction, setHopAction] = useState<HopTopologyAction | null>(null)
  const [hopEdit, setHopEdit] = useState<NativeHopSelection | null>(null)
  const [hopDirty, setHopDirty] = useState(false)
  const [antiDpiDirty, setAntiDpiDirty] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<NativeGroup | null>(null)
  const [strategy, setStrategy] = useState<'selector' | 'round-robin' | 'url-test'>('round-robin')
  const [defaultMember, setDefaultMember] = useState('')
  const [probeUrl, setProbeUrl] = useState('')
  const [probeInterval, setProbeInterval] = useState('300')
  const [probeTimeout, setProbeTimeout] = useState('5000')
  const [probeTolerance, setProbeTolerance] = useState('50')
  const [probeLazy, setProbeLazy] = useState<boolean | null>(true)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const sequence = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++sequence.current
    setLoading(true)
    setError(false)
    try {
      const [result, supported] = await Promise.all([
        $fetch<NativeRoutingGraph>(`/api/core-configurations/blazecore/${configId}/routing-links`, { retry: 0 }),
        $fetch<EgressCapabilities>(`/api/core-configurations/blazecore/${configId}/egress-capabilities`, { retry: 0 })
          .catch(() => null),
      ])
      if (request === sequence.current) {
        setSavedGraph(result)
        setCapabilities(supported)
      }
    } catch { if (request === sequence.current) { setError(true); setSavedGraph(null) } }
    finally { if (request === sequence.current) setLoading(false) }
  }, [configId])

  useEffect(() => { void refresh(); return () => { sequence.current += 1 } }, [refresh, sourceRevision])
  const policyDirty = editing !== null && (strategy !== editing.strategy ||
    (strategy === 'selector' && defaultMember !== (editing.default ?? '')) ||
    (strategy === 'url-test' && (probeUrl.trim() !== '' ||
      probeInterval !== (editing.strategy === 'url-test' ? '' : '300') ||
      probeTimeout !== (editing.strategy === 'url-test' ? '' : '5000') ||
      probeTolerance !== (editing.strategy === 'url-test' ? '' : '50') ||
      probeLazy !== (editing.strategy === 'url-test' ? null : true))))
  const dirty = formDirty || policyDirty || hopDirty || antiDpiDirty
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
  }
  function editGroupPolicy(item: NativeGroup) {
    if (!canEdit || !item.editable_policy || creating || pending) return
    setStrategy(item.strategy === 'selector' ? 'selector' : item.strategy === 'url-test' ? 'url-test' : 'round-robin')
    setDefaultMember(item.default ?? '')
    setProbeUrl('')
    setProbeInterval(item.strategy === 'url-test' ? '' : '300')
    setProbeTimeout(item.strategy === 'url-test' ? '' : '5000')
    setProbeTolerance(item.strategy === 'url-test' ? '' : '50')
    setProbeLazy(item.strategy === 'url-test' ? null : true)
    setEditing(item)
  }
  function beginCreate(protocol: NativeEgressProtocol, awg = false, groupName?: string) {
    if (!canStage || !capabilities?.protocols.includes(protocol) || editing || pending) return
    setCreating({ protocol, awg, groupName })
  }
  function beginInsert(pathName: string, position: number, protocol: NativeEgressProtocol, awg = false) {
    if (!selectedGroup || !canStage || !capabilities || pending || creating || editing || removePath || hopAction || hopEdit ||
      graph?.revision !== sourceRevision || !selectedGroup.editable_policy ||
      !capabilities.protocols.includes(protocol)) return
    const path = selectedGroup.paths.find(item => item.member === pathName)
    if (!path || path.hops.length >= capabilities.max_hops || position < 0 || position > path.hops.length) return
    setCreating({ groupName: selectedGroup.name, pathName, insertPosition: position, protocol, awg })
  }
  function editHop(pathName: string, hopIndex: number, protocol: NativeEgressProtocol) {
    if (!selectedGroup || !canStage || pending || creating || editing || removePath ||
      hopEdit || graph?.revision !== sourceRevision || !selectedGroup.editable_policy) return
    setHopEdit({ groupName: selectedGroup.name, pathName, hopIndex, protocol })
  }
  function reorderHop(pathName: string, fromIndex: number, toIndex: number) {
    if (!selectedGroup || !directEdit || pending || graph?.revision !== sourceRevision || hopEdit) return
    setHopAction({ kind: 'move', groupName: selectedGroup.name, pathName, fromIndex, toIndex })
  }
  function removeHop(pathName: string, hopIndex: number) {
    if (!selectedGroup || !directEdit || pending || graph?.revision !== sourceRevision || hopEdit) return
    setHopAction({ kind: 'remove', groupName: selectedGroup.name, pathName, hopIndex })
  }
  async function applyHopAction() {
    if (!hopAction || !canStage || pending || graph?.revision !== sourceRevision) return
    setPending(true)
    try {
      const change: BlazeEgressChange = hopAction.kind === 'move'
        ? { operation: 'egress_hop_reorder', group_name: hopAction.groupName, path_name: hopAction.pathName,
            from_index: hopAction.fromIndex, to_index: hopAction.toIndex }
        : { operation: 'egress_hop_remove', group_name: hopAction.groupName, path_name: hopAction.pathName,
            hop_index: hopAction.hopIndex }
      if (await onStageEgress(change)) {
        toast.success(tr('draftStaged'))
        setHopAction(null)
      }
    } finally { setPending(false) }
  }
  async function deletePath() {
    if (!removePath || !canStage || pending || graph?.revision !== sourceRevision) return
    setPending(true)
    try {
      if (await onStageEgress({
        operation: 'egress_path_remove', group_name: removePath.groupName, path_name: removePath.pathName,
      })) {
        toast.success(tr('draftStaged'))
        setRemovePath(null)
      }
    } finally { setPending(false) }
  }
  const rawProbeNumbers = [probeInterval, probeTimeout, probeTolerance]
  const probeParameters = rawProbeNumbers.map(value => value.trim() ? Number(value) : undefined)
  const hasSavedProbe = editing?.strategy === 'url-test' && editing.probe_configured === true
  const validProbe = strategy === 'url-test' && (editing?.members.length ?? 0) >= 2 &&
    ((probeUrl.trim().startsWith('https://') && probeUrl.trim().length <= 256) ||
      (hasSavedProbe && !probeUrl.trim())) &&
    probeParameters.every((value, index) => value === undefined ? hasSavedProbe :
      Number.isInteger(value) && value >= [5, 100, 0][index] && value <= [3600, 60000, 10000][index]) &&
    (probeLazy !== null || hasSavedProbe)
  const validPolicy = strategy === 'round-robin' ||
    (strategy === 'selector' && !!(editing?.members.length && editing.members.includes(defaultMember))) ||
    validProbe
  const canSave = canStage && !pending && !!editing && graph?.revision === sourceRevision && policyDirty && validPolicy

  async function stagePolicy() {
    setConfirm(false)
    if (!canSave || !editing || !savedGraph) return
    // A group created earlier in this same Draft is absent from the saved snapshot.
    // Use its validated preview as the baseline for the staged policy change.
    const savedPolicy = savedGraph.groups.find(group => group.name === editing.name) ?? editing
    const accepted = await onStageGroupPolicy({
      name: editing.name, strategy, default: strategy === 'selector' ? defaultMember : null,
      ...(strategy === 'url-test' ? {
        ...(probeUrl.trim() ? { url: probeUrl.trim() } : {}),
        ...(probeParameters[0] !== undefined ? { interval: probeParameters[0] } : {}),
        ...(probeParameters[1] !== undefined ? { timeout: probeParameters[1] } : {}),
        ...(probeParameters[2] !== undefined ? { tolerance: probeParameters[2] } : {}),
        ...(probeLazy !== null ? { lazy: probeLazy } : {}),
      } : {}),
    }, { strategy: savedPolicy.strategy, default: savedPolicy.default ?? null })
    if (accepted) setEditing(null)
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
        onRowClick={openGroup} canEditRow={() => false}
        getRowActions={group => [
          { key: 'details', label: tr('outboundDetailsTitle'),
            icon: <Eye className="size-4 shrink-0" aria-hidden />,
            onSelect: () => openGroup(group) },
          ...(canStage && !pending && graph?.revision === sourceRevision && (usage.get(group.name) ?? 0) === 0
            ? [{ key: 'remove-group', label: tr('nativeEntryRemove'),
                icon: <Trash2 className="size-4 shrink-0" aria-hidden />,
                onSelect: () => { setSelected(null); setRemoveGroup(group.name) } }]
            : []),
        ]}
        emptyLabel={tr('outboundEmpty')}
        searchPlaceholder={tr('outboundSearch')}
        toolbarActions={canStage ? <DropdownMenu>
          <DropdownMenuTrigger asChild><Button type="button" size="sm"><Plus className="me-2 size-4" aria-hidden />{tr('outboundAdd')}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!capabilities?.protocols.includes('wireguard')}
              onSelect={() => beginCreate('wireguard')}>WireGuard · client</DropdownMenuItem>
            <DropdownMenuItem disabled={!capabilities?.protocols.includes('wireguard')}
              onSelect={() => beginCreate('wireguard', true)}>AmneziaWG · client</DropdownMenuItem>
            <DropdownMenuItem disabled={!capabilities?.protocols.includes('reality')}
              onSelect={() => beginCreate('reality')}>REALITY / VLESS · client</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('round-robin')}>{tr('egressAdvancedRoundRobin')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('selector')}>{tr('egressAdvancedSelector')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('url-test')}>{tr('egressAdvancedUrlTest')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCreateTemplate('multi-hop')}>{tr('egressAdvancedJson')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu> : undefined}
      />
      {!capabilities && canEdit && <p role="status" className="text-xs text-muted-foreground">{tr('egressCapabilitiesUnavailable')}</p>}
      {graph.revision !== sourceRevision && <p role="status" className="text-xs text-muted-foreground">{tr('outboundStale')}</p>}
    </>}
    <BlazeCoreAntiDpiSection configId={configId} revision={sourceRevision} canEdit={canStage}
      inbounds={graph?.revision === sourceRevision ? graph.inbounds : []}
      draftOverview={draftAntiDpi} onStage={onStageAntiDpi} onDirtyChange={setAntiDpiDirty} />
    <Dialog open={!!selectedGroup && !editing && !creating && !hopEdit && !hopAction && !removePath && !removeGroup}
      onOpenChange={open => { if (!open && !editing && !creating && !hopEdit && !hopAction && !removePath) setSelected(null) }}>
      <DialogContent className="flex max-h-[90dvh] w-[calc(100vw-2rem)] max-w-4xl flex-col gap-4 overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-all">{selectedGroup?.name ?? tr('outboundDetailsTitle')}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-2">
            <span>{selectedGroup?.strategy}</span>
            <span aria-hidden>·</span>
            <span>{selectedGroup?.protocols.join(' → ') || tr('outboundNativeChain')}</span>
            <span aria-hidden>·</span>
            <span>{tr('outboundUsedBy', { count: usage.get(selectedGroup?.name ?? '') ?? 0 })}</span>
          </DialogDescription>
        </DialogHeader>
        {selectedGroup && <>
          <div className="flex flex-wrap gap-2">
            {canStage && selectedGroup.editable_policy && <Button variant="outline" size="sm" type="button"
              disabled={pending || graph?.revision !== sourceRevision}
              onClick={() => editGroupPolicy(selectedGroup)}>{tr('egressEditPolicy')}</Button>}
            {canStage && <Button type="button" size="sm" variant="outline"
              disabled={pending || graph?.revision !== sourceRevision || (usage.get(selectedGroup.name) ?? 0) > 0}
              onClick={() => { setSelected(null); setRemoveGroup(selectedGroup.name) }}>
              <Trash2 className="me-1.5 size-4" aria-hidden />{tr('nativeEntryRemove')}
            </Button>}
            {canStage && selectedGroup.editable_policy && !!capabilities?.protocols.length && <Button
              type="button" size="sm" variant="outline"
              disabled={pending || graph?.revision !== sourceRevision || selectedGroup.paths.length >= capabilities.max_group_paths}
              onClick={() => beginCreate(capabilities.protocols[0], false, selectedGroup.name)}>
              <Plus className="me-2 size-4" aria-hidden />{tr('egressAddPath')}
            </Button>}
          </div>
          {(usage.get(selectedGroup.name) ?? 0) > 0 && <p className="text-xs text-muted-foreground">
            {tr('nativeGroupRemoveLinked')}
          </p>}
          <BlazeCoreEgressPaths group={selectedGroup}
            supportedProtocols={capabilities?.protocols} maxHops={capabilities?.max_hops ?? 3}
            onInsertHop={canStage && !pending && !!capabilities && selectedGroup.editable_policy &&
              graph?.revision === sourceRevision ? beginInsert : undefined}
            onEditHop={canStage && !pending && selectedGroup.editable_policy && graph?.revision === sourceRevision
              ? editHop : undefined}
            onBindPreset={canStage && !pending && !dirty && graph?.revision === sourceRevision
              ? (pathName, hopIndex, field) => onNavigatePresets(selectedGroup.name, pathName, hopIndex, field)
              : undefined}
            onMoveHop={canStage && !pending && selectedGroup.editable_policy && graph?.revision === sourceRevision
              ? reorderHop : undefined}
            onRemoveHop={canStage && !pending && selectedGroup.editable_policy && graph?.revision === sourceRevision
              ? removeHop : undefined}
            onRemovePath={canStage && !pending && selectedGroup.editable_policy && graph?.revision === sourceRevision
              ? pathName => setRemovePath({ groupName: selectedGroup.name, pathName }) : undefined} />
        </>}
        <DialogFooter className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setSelected(null)}>
            {tr('routeClose')}
          </Button>
          <Button type="button" size="sm" onClick={() => { setSelected(null); onNavigateRouting() }}>
            {tr('outboundRouting')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {creating && capabilities && <BlazeCoreEgressEditor
      key={`${creating.groupName ?? 'new'}:${creating.pathName ?? 'path'}:${creating.insertPosition ?? -1}:${creating.protocol}:${creating.awg ?? false}`}
      groupName={creating.groupName}
      pathName={creating.pathName} insertPosition={creating.insertPosition}
      initialProtocol={creating.protocol} initialAmnezia={creating.awg}
      supportedProtocols={capabilities.protocols}
      onClose={() => setCreating(null)} onStage={onStageEgress} onDirtyChange={setFormDirty} />}
    {hopEdit && <BlazeCoreEgressHopDialog
      key={`${hopEdit.groupName}:${hopEdit.pathName}:${hopEdit.hopIndex}:${sourceRevision}`}
      target={hopEdit}
      onClose={() => { setHopEdit(null); setHopDirty(false) }}
      onStage={onStageEgress} onDirtyChange={setHopDirty} />}
    {editing && <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) setEditing(null) }}
      title={tr('groupEditTitle')} description={tr('groupEditDescription')} showDescription
      initialData={{ strategy: editing.strategy, default: editing.default ?? '', url: '',
        interval: editing.strategy === 'url-test' ? '' : '300',
        timeout: editing.strategy === 'url-test' ? '' : '5000',
        tolerance: editing.strategy === 'url-test' ? '' : '50',
        lazy: editing.strategy === 'url-test' ? null : true }}
      getCurrentData={() => ({ strategy, default: strategy === 'selector' ? defaultMember : '',
        url: probeUrl, interval: probeInterval, timeout: probeTimeout,
        tolerance: probeTolerance, lazy: probeLazy })}
      inlinePersistValidation={false}
      footerExtra={<Button type="button" size="sm" disabled={!canSave} onClick={() => setConfirm(true)}>
        {pending ? tr('groupSaving') : tr('draftStage')}
      </Button>}>
      <div className="space-y-3">
        <label className="block space-y-2 text-sm"><span>{tr('groupStrategy')}</span>
          <Select value={strategy} disabled={pending} onValueChange={value => setStrategy(value as 'round-robin' | 'selector' | 'url-test')}>
            <SelectTrigger aria-label={tr('groupStrategy')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="round-robin">Round-robin</SelectItem>
              <SelectItem value="selector" disabled={!editing.members.length}>Selector</SelectItem>
              <SelectItem value="url-test" disabled={editing.members.length < 2}>URL-test</SelectItem>
            </SelectContent>
          </Select>
        </label>
        {strategy === 'selector' && <label className="block space-y-2 text-sm"><span>{tr('groupDefault')}</span>
          <Select value={defaultMember} disabled={pending || !editing.members.length} onValueChange={setDefaultMember}>
            <SelectTrigger aria-label={tr('groupDefault')}><SelectValue placeholder={tr('groupSelectDefault')} /></SelectTrigger>
            <SelectContent>{editing.members.map(member => <SelectItem key={member} value={member}>{member}</SelectItem>)}</SelectContent>
          </Select>
        </label>}
        {strategy === 'url-test' && <div className="space-y-3 rounded-md border p-3">
          <p className="text-xs text-muted-foreground">{tr('nativeProbeWriteOnly')}</p>
          <label className="block space-y-1.5 text-sm"><span>{tr('nativeProbeUrl')}</span>
            <Input type="url" aria-label={tr('nativeProbeUrl')} dir="ltr" value={probeUrl}
              placeholder="https://example.org/generate_204" disabled={pending}
              onChange={event => setProbeUrl(event.target.value)} />
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            {([
              { label: 'nativeProbeInterval', value: probeInterval, setValue: setProbeInterval, min: 5, max: 3600 },
              { label: 'nativeProbeTimeout', value: probeTimeout, setValue: setProbeTimeout, min: 100, max: 60000 },
              { label: 'nativeProbeTolerance', value: probeTolerance, setValue: setProbeTolerance, min: 0, max: 10000 },
            ] as const).map(item => <label key={item.label} className="block space-y-1.5 text-sm">
              <span>{tr(item.label)}</span>
              <Input type="number" aria-label={tr(item.label)} value={item.value} min={item.min} max={item.max}
                disabled={pending} onChange={event => item.setValue(event.target.value)} />
            </label>)}
          </div>
          <label className="block space-y-1.5 text-sm"><span>{tr('nativeProbeLazy')}</span>
            <Select value={probeLazy === null ? 'keep' : probeLazy ? 'yes' : 'no'}
              disabled={pending} onValueChange={value => setProbeLazy(value === 'keep' ? null : value === 'yes')}>
              <SelectTrigger aria-label={tr('nativeProbeLazy')}><SelectValue /></SelectTrigger>
              <SelectContent>
                {hasSavedProbe && <SelectItem value="keep">{tr('nativeProbeKeep')}</SelectItem>}
                <SelectItem value="yes">{tr('nativeProbeEnabled')}</SelectItem>
                <SelectItem value="no">{tr('nativeProbeDisabled')}</SelectItem>
              </SelectContent>
            </Select>
          </label>
        </div>}
        <p className="text-xs text-muted-foreground">{tr('groupCredentialsProtected')}</p>
      </div>
    </CoreEditorFormDialog>}
    <NativeEntryRemoveDialog
      target={removeGroup ? { kind: 'group', name: removeGroup } : null}
      onClose={() => { setRemoveGroup(null); setSelected(null) }}
      onStage={target => onStageEntryRemove({ operation: 'native_entry_remove', ...target })} />
    <AlertDialog open={hopAction !== null} onOpenChange={open => { if (!open && !pending) setHopAction(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('egressHopConfirm')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('egressHopConfirmDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={pending || graph?.revision !== sourceRevision}
          onClick={event => { event.preventDefault(); void applyHopAction() }}>{tr('routeConfirmSave')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={removePath !== null} onOpenChange={open => { if (!open && !pending) setRemovePath(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('egressRemoveConfirm')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('egressRemoveDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={pending || graph?.revision !== sourceRevision}
          onClick={event => { event.preventDefault(); void deletePath() }}>{tr('egressRemovePath')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('groupConfirmTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('groupConfirmDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{tr('groupCancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!canSave} onClick={event => { event.preventDefault(); stagePolicy() }}>
          {tr('draftStage')}
        </AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}

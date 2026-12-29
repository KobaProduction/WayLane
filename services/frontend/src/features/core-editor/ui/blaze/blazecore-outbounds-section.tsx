import { useQuery } from '@tanstack/react-query'
import { useRoutingGraph } from '../../model/use-routing-graph'
import { canInsertInto, groupControls, egressLabels, egressRows, managedDirect, singleTunnel, isProfiledDirect, type EgressSection } from '../../lib/egress-sections'
import { NamedPaths } from './named-paths'
import { RenameObjectDialog } from './rename-object-dialog'
import { EndpointDialog } from './endpoint-dialog'
import { outboundProtocols } from '../../model/blaze/outbound-protocol'
import type { EndpointSelection } from '../../model/blaze/endpoint-selection'
import type { BlazeEntryChange, EntryRemoval } from '../../lib/blaze-document-draft'
import { useEffect, useMemo, useState } from 'react'
import { Eye, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { useOutboundLatency } from '../shared/outbound-latency'
import { EndpointTable } from '../shared/endpoint-table'
import type { ProtocolAction } from '../../model/endpoint-catalog'
import { BlazeCoreEgressPaths } from './blazecore-egress-paths'
import { BlazeCoreAntiDpiSection } from './blazecore-anti-dpi-section'
import type { NativeAntiDpiOverview } from '../../model/blaze/runtime-snapshots'
import { dependenciesFor, NativeEntryRemoveDialog } from './native-entry-remove-dialog'
import { BlazeCoreEgressEditor } from './blazecore-egress-editor'
import type { NativeEgressProtocol } from './native-egress-fields'
import { BlazeCoreEgressHopDialog, type NativeHopSelection } from './blazecore-egress-hop-dialog'
import type { NativeGroup, NativeRoutingGraph } from '../../model/blaze/runtime-snapshots'
import { $fetch } from '@/shared/api/http'
import type { BlazeAntiDpiChange, BlazeEgressChange, BlazeGroupChange, BlazeNativeEntryChange } from '../../lib/blaze-document-draft'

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
}
type PathToRemove = { groupName: string; pathName: string }
type HopTopologyAction =
  | { kind: 'move'; groupName: string; pathName: string; fromIndex: number; toIndex: number }
  | { kind: 'remove'; groupName: string; pathName: string; hopIndex: number }

type OutboundProps = {
  tab: EgressSection
  configId: string
  sourceRevision: number
  canEdit: boolean
  disableImmediateWrites: boolean
  disableStaging: boolean
  draftGraph: NativeRoutingGraph | null
  draftAntiDpi: NativeAntiDpiOverview | null
  onStageAntiDpi: (change: BlazeAntiDpiChange) => Promise<boolean>
  onBulkRemove: (removals: EntryRemoval[]) => void
  onStageEndpoint: (change: BlazeEntryChange) => Promise<boolean>
  onStageEntryRemove: (change: BlazeNativeEntryChange) => Promise<boolean>
  onStageEgress: (change: BlazeEgressChange) => Promise<boolean>
  stagedGroupPolicies: Record<string, BlazeGroupChange>
  onStageGroupPolicy: (change: BlazeGroupChange, savedPolicy: { strategy: string; default: string | null }) => Promise<boolean>
  onNavigateRouting: () => void
  onNavigatePresets: (groupName: string, pathName: string, hopIndex: number,
                      field: 'wg.private_key' | 'reality.public_key') => void
  onDirtyChange: (dirty: boolean) => void
}
function useNativeOutboundGraph({ configId, sourceRevision, draftGraph, stagedGroupPolicies }: OutboundProps) {
  const { savedGraph, loading, error, refresh: refreshGraph } = useRoutingGraph(configId, sourceRevision)
  const endpoint = `/api/core-configurations/blazecore/${configId}/egress-capabilities`
  const capabilities = useQuery({
    queryKey: [endpoint, sourceRevision],
    queryFn: () => $fetch<EgressCapabilities>(endpoint, { retry: 0 }),
    retry: false,
  })
  const graph = useMemo(() => draftGraph ?? (savedGraph && ({
    ...savedGraph, groups: savedGraph.groups.map(group => {
      const staged = stagedGroupPolicies[group.name]
      return staged ? { ...group, strategy: staged.strategy, default: staged.default } : group
    }),
  })), [draftGraph, savedGraph, stagedGroupPolicies])
  const refresh = () => Promise.all([refreshGraph(), capabilities.refetch()])
  return { savedGraph, graph, refresh, capabilities: capabilities.data ?? null, loading: loading || capabilities.isLoading, error }
}

function useOutboundModals() {
  const [creating, setCreating] = useState<CreateState | null>(null)
  const [formDirty, setFormDirty] = useState(false)
  const [removePath, setRemovePath] = useState<PathToRemove | null>(null)
  const [removeGroup, setRemoveGroup] = useState<string | null>(null)
  const [hopAction, setHopAction] = useState<HopTopologyAction | null>(null)
  const [hopEdit, setHopEdit] = useState<NativeHopSelection | null>(null)
  const [hopDirty, setHopDirty] = useState(false)
  const [direct, setDirect] = useState<{ name?: string; automatic?: boolean } | null>(null)
  const [antiDpiDirty, setAntiDpiDirty] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string>()
  const [endpoint, setEndpoint] = useState<EndpointSelection | null>(null)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  return { creating, setCreating, formDirty, setFormDirty, removePath, setRemovePath, removeGroup, setRemoveGroup,
    hopAction, setHopAction, hopEdit, setHopEdit, hopDirty, setHopDirty, direct, setDirect, antiDpiDirty, setAntiDpiDirty,
    selected, setSelected, renaming, setRenaming, endpoint, setEndpoint, pending, setPending, confirm, setConfirm }
}

function useOutboundPolicy() {
  const [editing, setEditing] = useState<NativeGroup | null>(null)
  const [strategy, setStrategy] = useState<'selector' | 'round-robin' | 'url-test'>('round-robin')
  const [defaultMember, setDefaultMember] = useState('')
  const [probeUrl, setProbeUrl] = useState('')
  const [probeInterval, setProbeInterval] = useState('300')
  const [probeTimeout, setProbeTimeout] = useState('5000')
  const [probeTolerance, setProbeTolerance] = useState('50')
  const [probeLazy, setProbeLazy] = useState<boolean | null>(true)
  return { editing, setEditing, strategy, setStrategy, defaultMember, setDefaultMember, probeUrl, setProbeUrl,
    probeInterval, setProbeInterval, probeTimeout, setProbeTimeout, probeTolerance, setProbeTolerance, probeLazy, setProbeLazy }
}

type OutboundPolicy = ReturnType<typeof useOutboundPolicy>

function outboundPolicyIsDirty({ editing, strategy, defaultMember, probeUrl, probeInterval, probeTimeout, probeTolerance, probeLazy }: OutboundPolicy) {
  return editing !== null && (strategy !== editing.strategy ||
    (strategy === 'selector' && defaultMember !== (editing.default ?? '')) ||
    (strategy === 'url-test' && (probeUrl.trim() !== '' ||
      probeInterval !== (editing.strategy === 'url-test' ? '' : '300') ||
      probeTimeout !== (editing.strategy === 'url-test' ? '' : '5000') ||
      probeTolerance !== (editing.strategy === 'url-test' ? '' : '50') ||
      probeLazy !== (editing.strategy === 'url-test' ? null : true))))
}

function outboundProbe({ editing, strategy, probeUrl, probeInterval, probeTimeout, probeTolerance, probeLazy }: OutboundPolicy) {
  const rawProbeNumbers = [probeInterval, probeTimeout, probeTolerance]
  const probeParameters = rawProbeNumbers.map(value => value.trim() ? Number(value) : undefined)
  const hasSavedProbe = editing?.strategy === 'url-test' && editing.probe_configured === true
  const validProbe = strategy === 'url-test' && (editing?.members.length ?? 0) >= 2 &&
    ((probeUrl.trim().startsWith('https://') && probeUrl.trim().length <= 256) ||
      (hasSavedProbe && !probeUrl.trim())) &&
    probeParameters.every((value, index) => value === undefined ? hasSavedProbe :
      Number.isInteger(value) && value >= [5, 100, 0][index] && value <= [3600, 60000, 10000][index]) &&
    (probeLazy !== null || hasSavedProbe)
  return { hasSavedProbe, validProbe, probeParameters }
}

function outboundPolicyIsValid({ strategy, editing, defaultMember }: OutboundPolicy, validProbe: boolean) {
  return strategy === 'round-robin' ||
    (strategy === 'selector' && !!(editing?.members.length && editing.members.includes(defaultMember))) ||
    validProbe
}

function useOutboundUsage(state: ReturnType<typeof useNativeOutboundGraph>) {
  const { graph } = state
  const usage = useMemo(() => new Map((graph?.groups ?? []).map(group => [group.name,
    graph?.inbounds.filter(item => item.group_name === group.name).length ?? 0])), [graph])
  return usage
}

function useOutboundSummary(graph: NativeRoutingGraph | null, modal: ReturnType<typeof useOutboundModals>, policy: OutboundPolicy, onDirtyChange: OutboundProps['onDirtyChange']) {
  const { formDirty, hopDirty, antiDpiDirty, selected } = modal
  const policyDirty = outboundPolicyIsDirty(policy)
  const dirty = formDirty || policyDirty || hopDirty || antiDpiDirty
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const selectedGroup = graph?.groups.find(group => group.name === selected)
  return { dirty, policyDirty, selectedGroup }
}

function useOutboundState(props: OutboundProps) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const { canEdit, disableImmediateWrites, disableStaging, onDirtyChange } = props
  const directEdit = canEdit && !disableImmediateWrites
  const canStage = canEdit && !disableStaging
  const graphState = useNativeOutboundGraph(props)
  const modal = useOutboundModals()
  const policy = useOutboundPolicy()
  const summary = useOutboundSummary(graphState.graph, modal, policy, onDirtyChange)
  const usage = useOutboundUsage(graphState)
  const probe = outboundProbe(policy)
  const validPolicy = outboundPolicyIsValid(policy, probe.validProbe)
  const canSave = canStage && !modal.pending && !!policy.editing && graphState.graph?.revision === props.sourceRevision && summary.policyDirty && validPolicy
  return { ...props, ...graphState, ...modal, ...policy, ...summary, usage, ...probe, canSave, tr, cancelLabel: t('cancel'), directEdit, canStage }
}

type OutboundState = ReturnType<typeof useOutboundState>

function openPolicyEditor(state: OutboundState, item: NativeGroup) {
  const { canEdit, creating, pending, setStrategy, setDefaultMember, setProbeUrl, setProbeInterval, setProbeTimeout,
    setProbeTolerance, setProbeLazy, setEditing } = state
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

function outboundInsert(state: OutboundState, pathName: string, position: number) {
  const { selectedGroup, canStage, capabilities, pending, creating, editing, removePath, hopAction, hopEdit,
  graph, sourceRevision, setCreating } = state
  const protocol = capabilities?.protocols[0]
  if (!selectedGroup || !canStage || !capabilities || !protocol || pending || creating || editing || removePath || hopAction || hopEdit ||
    graph?.revision !== sourceRevision || !selectedGroup.editable_policy) return
  const path = selectedGroup.paths.find(item => item.member === pathName)
  if (!path || !canInsertInto(path, capabilities.max_hops) || position < 0 || position > path.hops.length) return
  setCreating({ groupName: selectedGroup.name, pathName, insertPosition: position, protocol })
}

function outboundOpenActions(state: OutboundState) {
  const { canStage, capabilities, editing, pending, setCreating, selectedGroup, creating, removePath,
    hopEdit, graph, sourceRevision, setHopEdit } = state
  function beginCreate(protocol: NativeEgressProtocol, groupName?: string) {
    if (!canStage || !capabilities?.protocols.includes(protocol) || editing || pending) return
    setCreating({ protocol, groupName })
  }
  const beginInsert = (pathName: string, position: number) => outboundInsert(state, pathName, position)
  function editHop(pathName: string, hopIndex: number, protocol: NativeEgressProtocol) {
    if (!selectedGroup || !canStage || pending || creating || editing || removePath ||
      hopEdit || graph?.revision !== sourceRevision || !selectedGroup.editable_policy) return
    const path = selectedGroup.paths.find(item => item.member === pathName)
    if (path?.hops[hopIndex]?.[0] !== protocol) return
    setHopEdit({ groupName: selectedGroup.name, pathName, hopIndex, protocol, amnezia: path.amnezia?.[hopIndex] })
  }
  return { beginCreate, beginInsert, editHop }
}

function outboundOrderingActions(state: OutboundState) {
  const { selectedGroup, canStage, pending, graph, sourceRevision, hopEdit, setHopAction } = state
  function reorderHop(pathName: string, fromIndex: number, toIndex: number) {
    if (!selectedGroup?.editable_policy || !canStage || pending || graph?.revision !== sourceRevision || hopEdit) return
    setHopAction({ kind: 'move', groupName: selectedGroup.name, pathName, fromIndex, toIndex })
  }
  function removeHop(pathName: string, hopIndex: number) {
    if (!selectedGroup?.editable_policy || !canStage || pending || graph?.revision !== sourceRevision || hopEdit) return
    setHopAction({ kind: 'remove', groupName: selectedGroup.name, pathName, hopIndex })
  }
  return { reorderHop, removeHop }
}

function hopTopologyChange(hopAction: HopTopologyAction): BlazeEgressChange {
  return hopAction.kind === 'move'
    ? { operation: 'egress_hop_reorder', group_name: hopAction.groupName, path_name: hopAction.pathName,
        from_index: hopAction.fromIndex, to_index: hopAction.toIndex }
    : { operation: 'egress_hop_remove', group_name: hopAction.groupName, path_name: hopAction.pathName, hop_index: hopAction.hopIndex }
}

async function stageEgressChange(state: OutboundState, change: BlazeEgressChange, done: () => void) {
  const { setPending, onStageEgress, tr } = state
  setPending(true)
  try {
    if (await onStageEgress(change)) {
      toast.success(tr('draftStaged'))
      done()
    }
  } finally { setPending(false) }
}

function outboundTopologyActions(state: OutboundState) {
  const { hopAction, removePath, canStage, pending, graph, sourceRevision, setHopAction, setRemovePath } = state
  async function applyHopAction() {
    if (!hopAction || !canStage || pending || graph?.revision !== sourceRevision) return
    await stageEgressChange(state, hopTopologyChange(hopAction), () => setHopAction(null))
  }
  async function deletePath() {
    if (!removePath || !canStage || pending || graph?.revision !== sourceRevision) return
    await stageEgressChange(state, {
      operation: 'egress_path_remove', group_name: removePath.groupName, path_name: removePath.pathName,
    }, () => setRemovePath(null))
  }
  return { applyHopAction, deletePath }
}

function outboundProbeChange(state: OutboundState) {
  const { strategy, probeUrl, probeParameters, probeLazy } = state
  if (strategy !== 'url-test') return {}
  return {
    ...(probeUrl.trim() ? { url: probeUrl.trim() } : {}),
    ...(probeParameters[0] !== undefined ? { interval: probeParameters[0] } : {}),
    ...(probeParameters[1] !== undefined ? { timeout: probeParameters[1] } : {}),
    ...(probeParameters[2] !== undefined ? { tolerance: probeParameters[2] } : {}),
    ...(probeLazy !== null ? { lazy: probeLazy } : {}),
  }
}

async function stageOutboundPolicy(state: OutboundState) {
  const { setConfirm, canSave, editing, savedGraph, onStageGroupPolicy, strategy, defaultMember, setEditing } = state
  setConfirm(false)
  if (!canSave || !editing || !savedGraph) return
  // A group created earlier in this same Draft is absent from the saved snapshot.
  // Use its validated preview as the baseline for the staged policy change.
  const savedPolicy = savedGraph.groups.find(group => group.name === editing.name) ?? editing
  const accepted = await onStageGroupPolicy({
    name: editing.name, strategy, default: strategy === 'selector' ? defaultMember : null,
    ...outboundProbeChange(state),
  }, { strategy: savedPolicy.strategy, default: savedPolicy.default ?? null })
  if (accepted) setEditing(null)
}

function outboundCommands(state: OutboundState) {
  return { ...outboundOpenActions(state), ...outboundOrderingActions(state), ...outboundTopologyActions(state),
    openGroup: (group: NativeGroup) => state.setSelected(group.name),
    editGroupPolicy: (group: NativeGroup) => openPolicyEditor(state, group),
    stagePolicy: () => stageOutboundPolicy(state) }
}

type OutboundCommands = ReturnType<typeof outboundCommands>
type Section = { state: OutboundState; commands: OutboundCommands }

function outboundActions({ state, commands }: Section): ProtocolAction[] {
  const { capabilities, setEndpoint, setDirect, tr } = state
  return [
    ...outboundProtocols.map(kind => ({ value: kind, create: () => setEndpoint({ kind }) })),
    { value: 'wireguard', label: 'WireGuard / AmneziaWG', disabled: !capabilities?.protocols.includes('wireguard'),
      create: () => commands.beginCreate('wireguard') },
    { value: 'anti-dpi', label: tr('antiDpiTitle'), create: () => setDirect({}) },
  ]
}

function describeGroup(group: NativeGroup, { graph, usage, tr }: OutboundState) {
  const direct = isProfiledDirect(group)
  const protocols = direct ? [tr('antiDpiTitle')] : egressLabels(group)
  return {
    name: group.name, protocols: protocols.length ? protocols : [tr('outboundNativeChain')],
    usage: group === managedDirect ? graph?.inbounds.filter(item => item.mode === 'direct').length ?? 0 : usage.get(group.name) ?? 0,
    searchAliases: direct ? undefined : group.strategy,
  }
}

function OutboundGroupTable({ state, commands, rows }: Section & { rows: NativeGroup[] }) {
  const { graph, canStage, directEdit, sourceRevision, onBulkRemove, setEndpoint, tr, setRenaming,
    pending, usage, setSelected, setRemoveGroup, canEdit, capabilities } = state
  const { openGroup } = commands
  const test = useOutboundLatency(state.configId, rows.map(group => group.name), sourceRevision)
  if (!graph) return null
  const editable = canStage && !pending && graph.revision === sourceRevision
  function blockers(group: NativeGroup) {
    const refs = dependenciesFor(graph?.dependencies, group.name)
    if (!refs.length && usage.get(group.name)) return [group.name + ' · ' + tr('nativeGroupRemoveLinked')]
    return refs.map(ref => group.name + ' → ' + tr(`dependency_${ref.kind}`) + ' · ' + ref.name)
  }
  const actions = (group: NativeGroup) => group === managedDirect ? [test.action(group.name)] : [
    ...(state.tab === 'outbounds' ? [test.action(group.name)] : []),
    ...(directEdit && editable ? [{ key: 'rename', label: tr('renameObject'), onSelect: () => setRenaming(group.name) }] : []),
    { key: 'details', label: tr('outboundDetailsTitle'),
      icon: <Eye className="size-4 shrink-0" aria-hidden />, onSelect: () => openGroup(group) },
    ...(editable && (usage.get(group.name) ?? 0) === 0
      ? [{ key: 'remove-group', label: tr('nativeEntryRemove'),
          icon: <Trash2 className="size-4 shrink-0" aria-hidden />,
          onSelect: () => { setSelected(null); setRemoveGroup(group.name) } }]
      : []),
  ]
  if (state.tab !== 'outbounds') return <NamedPaths tab={state.tab} graph={graph}
    editable={editable} inline={{ rows, open: openGroup, actions, blockers }} onBulkRemove={onBulkRemove}
    onStage={state.onStageEndpoint} onDirty={state.onDirtyChange} />
  return <>
    {test.dialog}
    <EndpointTable toolbarActions={test.button} direction="outbound" data={rows} describe={group => describeGroup(group, state)}
      protocols={editable ? outboundActions({ state, commands }) : undefined}
      enableSelection={editable && rows.some(group => group !== managedDirect)}
      canSelectRow={group => group !== managedDirect} removalBlockers={index => blockers(rows[index])}
      onBulkRemove={indices => onBulkRemove(indices.map(index => ({
        operation: 'native_entry_remove', kind: 'group', name: rows[index].name,
      })))}
      getRowId={group => group.name}
      onRowClick={group => {
        if (group === managedDirect) return test.single(group.name)
        const tunnel = singleTunnel(group)
        if (editable && tunnel) state.setHopEdit(tunnel)
        else if (editable && isProfiledDirect(group)) state.setDirect({ name: group.name })
        else if (editable && group.endpoint) setEndpoint({ kind: group.endpoint, name: group.name })
        else openGroup(group)
      }} canEditRow={group => editable && (!!group.endpoint || !!singleTunnel(group) || isProfiledDirect(group))}
      getRowActions={actions}
    />
      {graph.inbounds.some(row => row.mode === 'anti-dpi-auto') && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{tr('routeAntiDpiAuto')}</p>
          <p className="text-muted-foreground break-all text-xs">
            {graph.inbounds.filter(row => row.mode === 'anti-dpi-auto').map(row => row.name).join(', ')}
          </p>
        </div>
        {editable && <Button type="button" size="sm" variant="outline" onClick={() => state.setDirect({ automatic: true })}>
          {tr('antiDpiTitle')}
        </Button>}
      </div>}
      {!capabilities && canEdit && <p role="status" className="text-xs text-muted-foreground">{tr('egressCapabilitiesUnavailable')}</p>}
      {graph.revision !== sourceRevision && <p role="status" className="text-xs text-muted-foreground">{tr('outboundStale')}</p>}
  </>
}

function OutboundPathTopology({ state, commands }: Section) {
  const { selectedGroup, canStage, pending, capabilities, graph, sourceRevision, dirty, onNavigatePresets, setRemovePath } = state
  const { beginInsert, editHop, reorderHop, removeHop } = commands
  if (!selectedGroup) return null
  const current = graph?.revision === sourceRevision
  const { edit: canEditTopology, extend } = groupControls(selectedGroup, canStage && !pending && current, capabilities)
  return <BlazeCoreEgressPaths group={selectedGroup}
            supportedProtocols={capabilities?.protocols} maxHops={capabilities?.max_hops ?? 3}
            onInsertHop={extend ? beginInsert : undefined}
            onEditHop={canEditTopology
              ? editHop : undefined}
            onBindPreset={canStage && !pending && !dirty && current
              ? (pathName, hopIndex, field) => onNavigatePresets(selectedGroup.name, pathName, hopIndex, field)
              : undefined}
            onMoveHop={canEditTopology
              ? reorderHop : undefined}
            onRemoveHop={canEditTopology
              ? removeHop : undefined}
            onRemovePath={canEditTopology && selectedGroup.paths.length > 1
              ? pathName => setRemovePath({ groupName: selectedGroup.name, pathName }) : undefined} />
}

function OutboundGroupActions({ state, commands }: Section) {
  const { selectedGroup, setSelected, tr, usage, canStage, pending, graph, sourceRevision, setRemoveGroup, capabilities } = state
  const { editGroupPolicy, beginCreate } = commands
  if (!selectedGroup) return null
  const { edit, extend, addPath } = groupControls(selectedGroup, canStage, capabilities)
  const inUse = (usage.get(selectedGroup.name) ?? 0) > 0
  const disabled = pending || graph?.revision !== sourceRevision
  return <>
    <div className="flex flex-wrap gap-2">
      {edit && <Button variant="outline" size="sm" type="button"
        disabled={disabled}
        onClick={() => editGroupPolicy(selectedGroup)}>{tr('egressEditPolicy')}</Button>}
      {canStage && <Button type="button" size="sm" variant="outline"
        disabled={disabled || inUse}
        onClick={() => { setSelected(null); setRemoveGroup(selectedGroup.name) }}>
        <Trash2 className="me-1.5 size-4" aria-hidden />{tr('nativeEntryRemove')}
      </Button>}
      {extend && capabilities && <Button
        type="button" size="sm" variant="outline"
        disabled={disabled || !addPath}
        onClick={() => beginCreate(capabilities.protocols[0], selectedGroup.name)}>
        <Plus className="me-2 size-4" aria-hidden />{tr('egressAddPath')}
      </Button>}
    </div>
    {inUse && <p className="text-xs text-muted-foreground">
      {tr('nativeGroupRemoveLinked')}
    </p>}
  </>
}

function OutboundGroupDetails({ state, commands }: Section) {
  const { selectedGroup, editing, creating, hopEdit, hopAction, removePath, removeGroup, setSelected, tr, usage, onNavigateRouting } = state
  const detailBlocked = !!(editing || creating || hopEdit || hopAction || removePath || removeGroup)
  return <Dialog open={!!selectedGroup && !detailBlocked}
      onOpenChange={open => { if (!open && !detailBlocked) setSelected(null) }}>
      <DialogContent className="flex max-h-[90dvh] w-[calc(100vw-2rem)] max-w-4xl flex-col gap-4 overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-all">{selectedGroup?.name ?? tr('outboundDetailsTitle')}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-2">
            {state.tab === 'balancers' && <span>{selectedGroup?.strategy} · </span>}
            <span>{selectedGroup && isProfiledDirect(selectedGroup) ? tr('antiDpiTitle')
              : (selectedGroup && egressLabels(selectedGroup).join(' · ')) || tr('outboundNativeChain')}</span>
            <span aria-hidden>·</span>
            <span>{tr('outboundUsedBy', { count: usage.get(selectedGroup?.name ?? '') ?? 0 })}</span>
          </DialogDescription>
        </DialogHeader>
        {selectedGroup && <>
          <OutboundGroupActions state={state} commands={commands} />
          <OutboundPathTopology state={state} commands={commands} />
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
}

function OutboundEntryEditors({ state }: { state: OutboundState }) {
  const { creating, capabilities, setCreating, onStageEgress, setFormDirty, hopEdit, sourceRevision, setHopEdit, setHopDirty } = state
  return <>
    {creating && capabilities && <BlazeCoreEgressEditor
      key={`${creating.groupName ?? 'new'}:${creating.pathName ?? 'path'}:${creating.insertPosition ?? -1}:${creating.protocol}`}
      groupName={creating.groupName}
      pathName={creating.pathName} insertPosition={creating.insertPosition}
      initialProtocol={creating.protocol}
      supportedProtocols={creating.groupName ? capabilities.protocols : [creating.protocol]}
      onClose={() => setCreating(null)} onStage={onStageEgress} onDirtyChange={setFormDirty} />}
    {hopEdit && <BlazeCoreEgressHopDialog
      key={`${hopEdit.groupName}:${hopEdit.pathName}:${hopEdit.hopIndex}:${sourceRevision}`}
      target={hopEdit}
      onClose={() => { setHopEdit(null); setHopDirty(false) }}
      onStage={onStageEgress} onDirtyChange={setHopDirty} />}
  </>
}

function OutboundPolicyDialog({ state }: { state: OutboundState }) {
  const { editing, pending, setEditing, tr, strategy, defaultMember, probeUrl, probeInterval, probeTimeout, probeTolerance, probeLazy,
    canSave, setConfirm, setStrategy, setDefaultMember, setProbeUrl, setProbeInterval, setProbeTimeout, setProbeTolerance, setProbeLazy, hasSavedProbe } = state
  if (!editing) return null
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) setEditing(null) }}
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
    </CoreEditorFormDialog>
}

function OutboundConfirmations({ state, commands }: Section) {
  const { graph, removeGroup, setRemoveGroup, setSelected, onStageEntryRemove, hopAction, pending, setHopAction, tr, cancelLabel,
    sourceRevision, removePath, setRemovePath, confirm, setConfirm, canSave } = state
  const { applyHopAction, deletePath, stagePolicy } = commands
  return <>
<NativeEntryRemoveDialog dependencies={graph?.dependencies}
      target={removeGroup ? { kind: 'group', name: removeGroup } : null}
      onClose={() => { setRemoveGroup(null); setSelected(null) }}
      onStage={target => onStageEntryRemove({ operation: 'native_entry_remove', ...target })} />
    <AlertDialog open={hopAction !== null} onOpenChange={open => { if (!open && !pending) setHopAction(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('egressHopConfirm')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('egressHopConfirmDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{cancelLabel}</AlertDialogCancel>
        <AlertDialogAction disabled={pending || graph?.revision !== sourceRevision}
          onClick={event => { event.preventDefault(); void applyHopAction() }}>{tr('routeConfirmSave')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={removePath !== null} onOpenChange={open => { if (!open && !pending) setRemovePath(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('egressRemoveConfirm')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('egressRemoveDescription')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{cancelLabel}</AlertDialogCancel>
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
  </>
}

/** Imported inline paths keep their native hop editor in their owning tab. */
export function BlazeCoreOutboundsSection(props: OutboundProps) {
  const state = useOutboundState(props)
  const commands = outboundCommands(state)
  const { loading, error, refresh, renaming, setRenaming, endpoint, onStageEndpoint, setEndpoint, tr, graph,
    sourceRevision, configId, draftAntiDpi, onStageAntiDpi, setAntiDpiDirty } = state
  const rows = useMemo(() => graph ? egressRows(graph, props.tab) : [], [graph, props.tab])
  return <section className="min-w-0 space-y-3">
    {loading && <p role="status" className="text-sm text-muted-foreground">{tr('outboundLoading')}</p>}
    {renaming && <RenameObjectDialog name={renaming} kind="group" onStage={onStageEndpoint}
      onClose={() => setRenaming(undefined)} />}
    {endpoint && <EndpointDialog direction="outbound" item={endpoint} onStage={onStageEndpoint}
      onStageReality={state.capabilities?.protocols.includes('reality') ? state.onStageEgress : undefined}
      onClose={() => setEndpoint(null)} onDirtyChange={state.setFormDirty} />}
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{tr('outboundLoadError')} <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}><RefreshCw className="size-4" />{tr('outboundReload')}</Button></p>}
    {!loading && <OutboundGroupTable state={state} commands={commands} rows={rows} />}
    {state.direct && <BlazeCoreAntiDpiSection mode={state.direct.automatic ? 'automatic' : 'manual'}
      inbounds={graph?.inbounds} name={state.direct.name} onClose={() => state.setDirect(null)}
      configId={configId} revision={sourceRevision} canEdit={props.canEdit}
      draftOverview={draftAntiDpi} onStage={onStageAntiDpi} onDirtyChange={setAntiDpiDirty} />}
    <OutboundGroupDetails state={state} commands={commands} />
    <OutboundEntryEditors state={state} />
    <OutboundPolicyDialog state={state} />
    <OutboundConfirmations state={state} commands={commands} />
  </section>
}

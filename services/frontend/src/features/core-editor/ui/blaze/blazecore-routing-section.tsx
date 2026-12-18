import { NamedPolicies } from './named-policies'
import type { BlazeEntryChange } from '../../lib/blaze-document-draft'
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { ArrowRight, Network, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { CoreEditorDataTable } from '../shared/core-editor-data-table'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { $fetch } from '@/shared/api/http'
import type { BlazeRouteChange, BlazeRuleChange } from '../../lib/blaze-document-draft'
import { BlazeCoreNativeRulesSection } from './blazecore-native-rules-section'
import type { NativeRulesSnapshot } from '../../model/blaze/runtime-snapshots'
import { nativeRoutingChoice, nativeRoutingDestination, nativeRoutingUpdate } from './routing-links'
import { BlazeCoreRoutingTopology } from './blazecore-routing-topology'
import type { NativeInboundRoute, NativeRoutingGraph } from '../../model/blaze/runtime-snapshots'


type Translate = (key: string, values?: Record<string, string | number>) => string

function projectDraftRouting(savedGraph: NativeRoutingGraph, stagedRoutes: Record<string, BlazeRouteChange>): NativeRoutingGraph {
  const inbounds = savedGraph.inbounds.map(item => {
    const staged = stagedRoutes[item.name]
    return staged ? {
      ...item, mode: staged.mode, group_name: staged.group_name,
      missing_group: staged.mode === 'group' && !savedGraph.groups.some(group => group.name === staged.group_name),
    } : item
  })
  return { ...savedGraph, inbounds }
}

function includeNamedChains(sourceGraph: NativeRoutingGraph): NativeRoutingGraph {
  return {
    ...sourceGraph, groups: [
      ...sourceGraph.groups,
      ...(sourceGraph.paths ?? []).filter(path => path.section === 'chains').map(path => ({
        name: path.name, strategy: 'chain', protocols: [], default: null,
        members: path.members ?? [], editable_policy: false, paths: [],
      })),
    ],
  }
}

type RoutingSetters = {
  setLoading: (next: boolean) => void
  setError: (next: boolean) => void
  setSavedGraph: (next: NativeRoutingGraph | null) => void
}

async function fetchRoutingGraph(endpoint: string, requests: RefObject<number>, state: RoutingSetters) {
  const request = ++requests.current
  state.setLoading(true)
  state.setError(false)
  try {
    const next = await $fetch<NativeRoutingGraph>(endpoint, { retry: 0, query: { editor_format: 'json-v1' } })
    if (request === requests.current) state.setSavedGraph(next)
  } catch {
    if (request === requests.current) {
      state.setError(true)
      state.setSavedGraph(null)
    }
  } finally { if (request === requests.current) state.setLoading(false) }
}

function useNativeRoutingGraph(endpoint: string, revision: number) {
  const [savedGraph, setSavedGraph] = useState<NativeRoutingGraph | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const requests = useRef(0)
  const refresh = useCallback(() => fetchRoutingGraph(endpoint, requests, { setLoading, setError, setSavedGraph }), [endpoint])
  useEffect(() => {
    void refresh()
    return () => { requests.current += 1 }
  }, [refresh, revision])
  return { savedGraph, loading, error, refresh }
}

function TopologyToolbar({ graph, loading, showTopology, setShowTopology, tr, selected, pending, refresh }: {
  graph: NativeRoutingGraph | null; loading: boolean; showTopology: boolean; setShowTopology: Dispatch<SetStateAction<boolean>>;
  tr: Translate; selected: NativeInboundRoute | null; pending: boolean; refresh: () => Promise<void>;
}) {
  return <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={!graph || loading}
          aria-expanded={showTopology} aria-controls="blazecore-routing-topology"
          onClick={() => setShowTopology(value => !value)}>
          <Network className="me-2 size-4" aria-hidden />
          {tr(showTopology ? 'routeHideTopology' : 'routeShowTopology')}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={loading || !!selected || pending} onClick={() => void refresh()}>
          <RefreshCw className="me-2 size-4" aria-hidden />{tr('routeReload')}
        </Button>
      </div>
    </div>
}

type RouteDialogCommon = {
  tr: Translate; pending: boolean; canSave: boolean; target: string; selected: NativeInboundRoute | null;
  chosenGroup: NativeRoutingGraph['groups'][number] | undefined;
}

function RouteTargetDialog(props: RouteDialogCommon & {
  graph: NativeRoutingGraph | null; baseline: string; setTarget: (target: string) => void; close: () => void; setConfirm: (value: boolean) => void;
}) {
  const { selected, pending, canSave, tr, target, chosenGroup, graph, baseline, setTarget, close, setConfirm } = props
  if (!selected) return null
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) close() }}
      title={tr('routeEditTitle', { name: selected.name })} description={tr('routeEditDescription')}
      showDescription inlinePersistValidation={false} size="md"
      initialData={baseline} getCurrentData={() => target}
      footerExtra={<Button type="button" disabled={!canSave} onClick={() => setConfirm(true)}>
        {pending ? tr('groupSaving') : tr('routeChange')}
      </Button>}>
      <div className="space-y-3">
        <label className="block space-y-2 text-sm"><span>{tr('routeDestination')}</span>
          <Select value={target} onValueChange={setTarget} disabled={pending}>
            <SelectTrigger aria-label={tr('routeDestination')}><SelectValue placeholder={tr('routeChooseEgress')} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="direct">{tr('routeDirect')}</SelectItem>
              {graph?.groups.map(group => <SelectItem key={group.name} value={`group:${group.name}`}>
                {group.name} · {group.protocols.join(' / ') || group.strategy}
              </SelectItem>)}
            </SelectContent>
          </Select>
        </label>
        <p className="text-xs text-muted-foreground">{selected.protocol.toUpperCase()} inbound <ArrowRight className="inline size-3" /> {target === 'direct' ? 'DIRECT' : chosenGroup ? `${chosenGroup.name} (${chosenGroup.protocols.join(' / ')})` : tr('routeChooseEgress')}</p>
        {selected.missing_group && <p role="alert" className="text-xs text-destructive">{tr('routeFormerGroupMissing')}</p>}
      </div>
    </CoreEditorFormDialog>
}

function RouteConfirmDialog({ confirm, setConfirm, stageRoute, tr, canSave, selected, target, chosenGroup }: RouteDialogCommon & {
  confirm: boolean; setConfirm: (value: boolean) => void; stageRoute: () => Promise<void>;
}) {
  return <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr('routeConfirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {tr('routeConfirmDescription', { source: selected?.name ?? '', destination: target === 'direct' ? 'DIRECT' : chosenGroup?.name ?? '' })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{tr('groupCancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={!canSave} onClick={event => { event.preventDefault(); stageRoute() }}>{tr('draftStage')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
}

function RouteInspectionDialog({ inspection, setInspection, onNavigateOutbounds, tr }: {
  inspection: NativeInboundRoute | null; setInspection: (value: NativeInboundRoute | null) => void;
  onNavigateOutbounds: () => void; tr: Translate;
}) {
  return <AlertDialog open={inspection !== null} onOpenChange={open => { if (!open) setInspection(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{inspection?.mode === 'anti-dpi-auto'
            ? tr('routeAntiDpiTitle', { name: inspection.name })
            : tr('routeComplexTitle', { name: inspection?.name ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>
            {tr(inspection?.mode === 'anti-dpi-auto' ? 'routeAntiDpiDescription' : 'routeComplexDescription')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr('routeClose')}</AlertDialogCancel>
          {inspection?.mode === 'anti-dpi-auto' && <Button type="button" size="sm"
            onClick={() => { setInspection(null); onNavigateOutbounds() }}>{tr('routeManageOutbounds')}</Button>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
}

/** A credential-free, shared routing-link editor for native BlazeCore. */
export function BlazeCoreRoutingSection({ configId, revision, canEdit, saving, draftGraph, draftRules, stagedRoutes,
  onStagePolicy, onStageRoute, onStageRule, onDirtyChange, onNavigateOutbounds }: {
  configId: string
  revision: number
  canEdit: boolean
  saving: boolean
  draftGraph: NativeRoutingGraph | null
  draftRules: NativeRulesSnapshot | null
  onStagePolicy: (change: BlazeEntryChange) => Promise<boolean>
  onStageRule: (change: BlazeRuleChange) => Promise<boolean>
  stagedRoutes: Record<string, BlazeRouteChange>
  onStageRoute: (change: BlazeRouteChange, savedChoice: string) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
  onNavigateOutbounds: () => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values)
  const endpoint = `/api/core-configurations/blazecore/${configId}/routing-links`
  const { savedGraph, loading, error, refresh } = useNativeRoutingGraph(endpoint, revision)
  const sourceGraph = useMemo(() => draftGraph ?? (savedGraph && projectDraftRouting(savedGraph, stagedRoutes)), [draftGraph, savedGraph, stagedRoutes])
  const graph = useMemo(() => sourceGraph && includeNamedChains(sourceGraph), [sourceGraph])
  const [selected, setSelected] = useState<NativeInboundRoute | null>(null)
  const [target, setTarget] = useState('')
  const [baseline, setBaseline] = useState('')
  const [confirm, setConfirm] = useState(false)
  const pending = saving
  const [inspection, setInspection] = useState<NativeInboundRoute | null>(null)
  const [showTopology, setShowTopology] = useState(false)
  const [ruleDirty, setRuleDirty] = useState(false)
  const draftDirty = selected !== null && target !== baseline
  useEffect(() => { onDirtyChange(draftDirty || ruleDirty) }, [draftDirty, ruleDirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

  const columns = useMemo((): ColumnDef<NativeInboundRoute, unknown>[] => [
    { accessorKey: 'name', header: tr('routeInbound'), cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span> },
    { accessorKey: 'protocol', header: tr('routeProtocol'), cell: ({ row }) => <Badge variant="outline">{row.original.protocol.toUpperCase()}</Badge> },
    { id: 'arrow', header: tr('routePath'), cell: () => <ArrowRight className="size-4 text-muted-foreground" aria-label={tr('topologyTo')} /> },
    { id: 'destination', header: tr('routeEgress'), cell: ({ row }) => <span className="break-words text-sm">{nativeRoutingDestination(row.original, graph?.groups ?? [], tr('routeAntiDpiAuto'))}</span> },
  ], [graph?.groups, t])

  function openRow(item: NativeInboundRoute) {
    if (!canEdit) return
    if (!item.editable) { setInspection(item); return }
    const initial = nativeRoutingChoice(item)
    setBaseline(initial)
    setTarget(initial)
    setSelected(item)
  }
  const chosenGroup = graph?.groups.find(group => `group:${group.name}` === target)
  const validTarget = !!nativeRoutingUpdate(graph?.revision ?? 0, target, graph?.groups ?? [])
  const canSave = canEdit && !pending && !!selected && !!graph && graph.revision === revision && !loading && target !== baseline && validTarget

  async function stageRoute() {
    setConfirm(false)
    if (!canSave || !selected || !graph || !savedGraph) return
    const savedRoute = savedGraph.inbounds.find(item => item.name === selected.name)
    const body = nativeRoutingUpdate(graph.revision, target, graph.groups)
    if (!body || (!savedRoute && !draftGraph)) return
    const accepted = await onStageRoute({
      name: selected.name, mode: body.mode, group_name: body.group_name ?? null,
    }, savedRoute ? nativeRoutingChoice(savedRoute) : baseline)
    if (accepted) setSelected(null)
  }

  const dialog = { tr, pending, canSave, target, selected, chosenGroup }
  return <section className="space-y-4" aria-label={tr('routeAria')}>
    <TopologyToolbar graph={graph} loading={loading} showTopology={showTopology} setShowTopology={setShowTopology}
      tr={tr} selected={selected} pending={pending} refresh={refresh} />
    {loading && <p role="status" className="text-sm text-muted-foreground">{tr('routeLoading')}</p>}
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{tr('routeLoadError')}</p>}
    {graph && !loading && <>
      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="outline">{tr('routeInboundCount', { count: graph.inbounds.length })}</Badge>
        <Badge variant="outline">{tr('routeGroupCount', { count: graph.groups.length })}</Badge>
      </div>
      <CoreEditorDataTable columns={columns} data={graph.inbounds}
        getRowId={entry => entry.name} getSearchableText={entry => `${entry.name} ${entry.protocol} ${entry.group_name ?? ''}`}
        enableSelection={false} onRowClick={openRow} canEditRow={row => canEdit && row.editable}
        getRowActions={row => !row.editable ? [{ key: 'inspect', label: tr('routeWhyDisabled'), onSelect: () => setInspection(row) }] : []}
        searchPlaceholder={tr('routeSearch')} emptyLabel={tr('routeEmpty')} />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-sm">
        {!graph.groups.length && <span className="text-muted-foreground">{tr('routeNoGroups')}</span>}
        <Button type="button" variant="outline" size="sm" onClick={onNavigateOutbounds}>
          {tr('routeManageOutbounds')}
        </Button>
      </div>
      <BlazeCoreNativeRulesSection key={configId} configId={configId} revision={revision} canEdit={canEdit}
        saving={saving} groups={graph.groups} draftSnapshot={draftRules}
        onStageRule={onStageRule} onDirtyChange={setRuleDirty} />
      {showTopology && <div id="blazecore-routing-topology">
        <BlazeCoreRoutingTopology graph={graph} />
      </div>}
      {graph.revision !== revision && <p role="status" className="text-xs text-muted-foreground">{tr('routeStale')}</p>}
    </>}
    <RouteTargetDialog {...dialog} graph={graph} baseline={baseline} setTarget={setTarget}
      close={() => setSelected(null)} setConfirm={setConfirm} />
    <RouteConfirmDialog {...dialog} confirm={confirm} setConfirm={setConfirm} stageRoute={stageRoute} />
    <RouteInspectionDialog inspection={inspection} setInspection={setInspection} onNavigateOutbounds={onNavigateOutbounds} tr={tr} />
    {sourceGraph && graph && <NamedPolicies graph={sourceGraph} editable={canEdit && !saving && !loading && graph.revision === revision}
      onStage={onStagePolicy} onDirty={setRuleDirty} />}
  </section>
}

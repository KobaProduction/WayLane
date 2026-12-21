import { BlazeCoreAntiDpiSection } from './blazecore-anti-dpi-section'
import { routingTargets } from '../../lib/egress-sections'
import { NamedPolicies } from './named-policies'
import type { BlazeAntiDpiChange, BlazeEntryChange } from '../../lib/blaze-document-draft'
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { ArrowRight, Network, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { CoreEditorSelect } from '../shared/core-editor-select'
import { RouteTable } from '../shared/route-table'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { useRoutingGraph } from '../../model/use-routing-graph'
import type { BlazeRouteChange, BlazeRuleChange } from '../../lib/blaze-document-draft'
import { BlazeCoreNativeRulesSection } from './blazecore-native-rules-section'
import type { NativeAntiDpiOverview, NativeRulesSnapshot } from '../../model/blaze/runtime-snapshots'
import { nativeRoutingChoice, nativeRoutingDestination, nativeRoutingUpdate, routeTargetLabel } from './routing-links'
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
        <CoreEditorSelect label={tr('routeDestination')} placeholder={tr('routeChooseEgress')}
          value={target} onValueChange={setTarget} disabled={pending} options={[
            { value: 'direct', label: tr('routeDirect') },
            ...(graph?.groups ?? []).map(group => ({
              value: 'group:' + group.name, label: group.name + ' · ' + routeTargetLabel(group, tr),
            })),
          ]} />
        <p className="text-xs text-muted-foreground">{selected.protocol.toUpperCase()} <ArrowRight className="inline size-3" /> {target === 'direct' ? 'DIRECT' : chosenGroup ? chosenGroup.name : tr('routeChooseEgress')}</p>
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

function RouteInspectionDialog({ inspection, setInspection, onAutomatic, tr }: {
  inspection: NativeInboundRoute | null; setInspection: (value: NativeInboundRoute | null) => void;
  onAutomatic: () => void; tr: Translate;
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
            onClick={() => { setInspection(null); onAutomatic() }}>{tr('routeAntiDpiAuto')}</Button>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
}

type RoutingSectionProps = {
  draftAntiDpi: NativeAntiDpiOverview | null
  onStageAntiDpi: (change: BlazeAntiDpiChange) => Promise<boolean>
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
}

export function BlazeCoreRoutingSection({ configId, revision, canEdit, saving, draftGraph, draftRules, stagedRoutes,
  onStagePolicy, onStageRoute, onStageRule, onDirtyChange, onNavigateOutbounds, draftAntiDpi, onStageAntiDpi }: RoutingSectionProps) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values)
  const { savedGraph, loading, error, refresh } = useRoutingGraph(configId, revision)
  const sourceGraph = useMemo(() => draftGraph ?? (savedGraph && projectDraftRouting(savedGraph, stagedRoutes)), [draftGraph, savedGraph, stagedRoutes])
  const graph = useMemo(() => sourceGraph && routingTargets(sourceGraph), [sourceGraph])
  const [selected, setSelected] = useState<NativeInboundRoute | null>(null)
  const [target, setTarget] = useState('')
  const [baseline, setBaseline] = useState('')
  const [confirm, setConfirm] = useState(false)
  const pending = saving
  const [inspection, setInspection] = useState<NativeInboundRoute | null>(null)
  const [showTopology, setShowTopology] = useState(false)
  const [automatic, setAutomatic] = useState(false)
  const [antiDirty, setAntiDirty] = useState(false)
  const [ruleDirty, setRuleDirty] = useState(false)
  const draftDirty = selected !== null && target !== baseline
  useEffect(() => { onDirtyChange(draftDirty || ruleDirty || antiDirty) }, [draftDirty, ruleDirty, antiDirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])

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
      <RouteTable data={graph.inbounds}
        describe={row => ({ source: row.name, protocol: row.protocol.toUpperCase(),
          destination: nativeRoutingDestination(row, graph.groups, tr) })}
        getRowId={entry => entry.name} getSearchableText={entry => `${entry.name} ${entry.protocol} ${entry.group_name ?? ''}`}
        enableSelection={false} onRowClick={openRow} canEditRow={row => canEdit && row.editable}
        getRowActions={row => !row.editable ? [{ key: 'inspect', label: tr('routeWhyDisabled'), onSelect: () => setInspection(row) }] : []}
        searchPlaceholder={tr('routeSearch')} emptyLabel={tr('routeEmpty')} />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-sm">
        {!graph.groups.length && <span className="text-muted-foreground">{tr('routeNoGroups')}</span>}
        {canEdit && <Button type="button" variant="outline" size="sm" disabled={saving || graph.revision !== revision}
          onClick={() => setAutomatic(true)}>{tr('routeAntiDpiAuto')}</Button>}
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
    <RouteInspectionDialog inspection={inspection} setInspection={setInspection} onAutomatic={() => setAutomatic(true)} tr={tr} />
    {automatic && graph && <BlazeCoreAntiDpiSection mode="automatic" onClose={() => setAutomatic(false)}
      configId={configId} revision={revision} canEdit={canEdit} inbounds={graph.inbounds}
      draftOverview={draftAntiDpi} onStage={onStageAntiDpi} onDirtyChange={setAntiDirty} />}
    {sourceGraph && graph && <NamedPolicies graph={sourceGraph} editable={canEdit && !saving && !loading && graph.revision === revision}
      onStage={onStagePolicy} onDirty={setRuleDirty} />}
  </section>
}

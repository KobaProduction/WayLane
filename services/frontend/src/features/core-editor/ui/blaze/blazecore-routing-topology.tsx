import { ArrowRight, Network, ShieldAlert } from 'lucide-react'
import { Badge } from '@/shared/ui/badge'
import { useTranslation } from 'react-i18next'
import { routeTargetLabel } from './routing-links'
import type { NativeRoutingGraph } from '../../model/blaze/runtime-snapshots'

type Inbound = NativeRoutingGraph['inbounds'][number]
type Group = NativeRoutingGraph['groups'][number]
type Translate = (key: string, values?: Record<string, string | number>) => string

const MODE_LABELS = {
  unassigned: 'topologyUnassigned', custom: 'topologyComplex', 'anti-dpi-auto': 'routeAntiDpiAuto',
}

function routeTargetName(mode: string, target: Group | undefined, tr: Translate) {
  if (target) return target.name
  if (mode === 'block') return tr('nativeRuleBlock')
  if (mode === 'direct') return 'DIRECT'
  return tr(MODE_LABELS[mode as keyof typeof MODE_LABELS] ?? 'topologyMissingGroup')
}

function TopologyBadges({ graph, tr }: { graph: NativeRoutingGraph; tr: Translate }) {
  const missing = graph.inbounds.filter(item => item.missing_group)
  const connected = graph.inbounds.filter(item => item.mode === 'group' && !item.missing_group)
  const custom = graph.inbounds.filter(item => item.mode === 'custom')
  return <div className="flex flex-wrap gap-2 text-xs">
    <Badge variant="outline">{tr('topologyConnected', { count: connected.length })}</Badge>
    <Badge variant="outline">{tr('topologyGroups', { count: graph.groups.length })}</Badge>
    {custom.length > 0 && <Badge variant="outline">{tr('topologyCustom', { count: custom.length })}</Badge>}
    {missing.length > 0 && <Badge variant="outline">{tr('topologyMissing', { count: missing.length })}</Badge>}
  </div>
}

function TopologyGroupPath({ path, preferred, tr }: { path: NonNullable<Group['paths']>[number]; preferred: boolean; tr: Translate }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
    <Badge variant="outline" className="max-w-full break-all">{path.member}</Badge>
    <div className="flex min-w-0 flex-wrap items-center gap-1 text-muted-foreground">
      {path.hops.map((hop, hopIndex) => <span key={hopIndex} className="inline-flex items-center gap-1">
        {hopIndex > 0 && <ArrowRight className="size-3 shrink-0" aria-label={tr('topologyTo')} />}
        <span className="whitespace-nowrap">{hop.map(label => label.toUpperCase()).join(' / ') || tr('egressPathUnknownHop')}</span>
      </span>)}
    </div>
    {preferred && <Badge variant="secondary">{tr('egressPathDefault')}</Badge>}
  </div>
}

function TopologyGroupPaths({ group, tr }: { group: Group; tr: Translate }) {
  if (!group.paths?.length) return null
  return <div className="mt-3 space-y-2 border-t pt-3">
    {group.paths.slice(0, 4).map((path, index) =>
      <TopologyGroupPath key={`${index}:${path.member}`} path={path} preferred={group.default === path.member} tr={tr} />)}
    {group.paths.length > 4 && <p className="text-xs text-muted-foreground">{tr('topologyMorePaths', { count: group.paths.length - 4 })}</p>}
  </div>
}

const ROUTE_HINTS = { 'anti-dpi-auto': 'routeAntiDpiDescription', custom: 'topologyComplexHint' }

function TopologyRouteHint({ item, tr }: { item: Inbound; tr: Translate }) {
  const hint = ROUTE_HINTS[item.mode as keyof typeof ROUTE_HINTS]
  return <>
    {(item.missing_group || item.mode === 'unassigned') && <p role="status" className="mt-2 flex items-center gap-2 border-t pt-2 text-xs text-destructive">
      <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
      {item.missing_group ? tr('topologyDangling', { name: item.group_name ?? '' }) : tr('topologyNoRoute')}
    </p>}
    {hint && <p className="mt-2 flex gap-2 border-t pt-2 text-xs text-muted-foreground">
      <Network className="size-3.5 shrink-0" aria-hidden />{tr(hint)}
    </p>}
  </>
}

function TopologyRoute({ item, groups, tr }: { item: Inbound; groups: Group[]; tr: Translate }) {
  const target = item.mode === 'group' ? groups.find(entry => entry.name === item.group_name) : undefined
  return <div role="listitem" className="min-w-0 rounded-md border p-3">
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <div className="min-w-0 flex-1 space-y-1">
        <span className="block break-all font-medium">{item.name}</span>
        <Badge variant="outline" className="text-[11px]">{item.protocol.toUpperCase()}</Badge>
      </div>
      <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-label={tr('topologyTo')} />
      <div className="min-w-0 flex-1 space-y-1">
        <span className="block break-all font-medium">{routeTargetName(item.mode, target, tr)}</span>
        {target ? <span className="block break-words text-xs text-muted-foreground">
          {routeTargetLabel(target, tr)}
          {!!target.paths.length && <> · {tr('egressPathCount', { count: target.paths.length })}</>}
        </span> : <span className="block text-xs text-muted-foreground">{item.mode}</span>}
      </div>
    </div>
    {target && <TopologyGroupPaths group={target} tr={tr} />}
    <TopologyRouteHint item={item} tr={tr} />
  </div>
}

/** Credential-free topology: the saved route, not a traffic probe or a Node-accepted graph. */
export function BlazeCoreRoutingTopology({ graph }: { graph: NativeRoutingGraph }) {
  const { t } = useTranslation()
  const tr: Translate = (key, values) => t(`coreEditor.blaze.${key}`, values)
  return <section className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4" aria-label={tr('topologyAria')}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{tr('topologyTitle')}</h3>
        <p className="text-xs text-muted-foreground">{tr('topologyDescription')}</p>
      </div>
      <TopologyBadges graph={graph} tr={tr} />
    </div>
    {graph.inbounds.length === 0 && <p className="text-xs text-muted-foreground">{tr('topologyEmpty')}</p>}
    <div className="grid min-w-0 gap-2 lg:grid-cols-2" role="list" aria-label={tr('topologyRoutes')}>
      {graph.inbounds.map(item => <TopologyRoute key={item.name} item={item} groups={graph.groups} tr={tr} />)}
    </div>
  </section>
}

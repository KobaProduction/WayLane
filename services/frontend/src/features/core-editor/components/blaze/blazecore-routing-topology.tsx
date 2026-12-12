import { ArrowRight, Network, ShieldAlert } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslation } from 'react-i18next'
import type { NativeRoutingGraph } from './routing-links'

/** Credential-free topology matching the original PasarGuard routing overview.
 * It displays the saved route, not a traffic probe or a Node-accepted graph. */
export function BlazeCoreRoutingTopology({ graph }: { graph: NativeRoutingGraph }) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values)
  const missing = graph.inbounds.filter(item => item.missing_group)
  const connected = graph.inbounds.filter(item => item.mode === 'group' && !item.missing_group)
  const custom = graph.inbounds.filter(item => item.mode === 'custom')

  return <section className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4" aria-label={tr('topologyAria')}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{tr('topologyTitle')}</h3>
        <p className="text-xs text-muted-foreground">
          {tr('topologyDescription')}
        </p>
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="outline">{tr('topologyConnected', { count: connected.length })}</Badge>
        <Badge variant="outline">{tr('topologyGroups', { count: graph.groups.length })}</Badge>
        {custom.length > 0 && <Badge variant="outline">{tr('topologyCustom', { count: custom.length })}</Badge>}
        {missing.length > 0 && <Badge variant="outline">{tr('topologyMissing', { count: missing.length })}</Badge>}
      </div>
    </div>
    {graph.inbounds.length === 0 && <p className="text-xs text-muted-foreground">{tr('topologyEmpty')}</p>}
    <div className="grid min-w-0 gap-2 lg:grid-cols-2" role="list" aria-label={tr('topologyRoutes')}>
      {graph.inbounds.map(item => {
        const group = graph.groups.find(entry => entry.name === item.group_name)
        const hasTarget = item.mode === 'group' && !!group
        const label = hasTarget ? group.name : item.mode === 'direct' ? 'DIRECT'
          : item.mode === 'unassigned' ? tr('topologyUnassigned') : item.mode === 'custom' ? tr('topologyComplex')
          : item.mode === 'anti-dpi-auto' ? tr('routeAntiDpiAuto')
          : tr('topologyMissingGroup')
        return <div key={item.name} role="listitem" className="min-w-0 rounded-md border p-3">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <div className="min-w-0 flex-1 space-y-1">
              <span className="block break-all font-medium">{item.name}</span>
              <Badge variant="outline" className="text-[11px]">{item.protocol.toUpperCase()}</Badge>
            </div>
            <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-label={tr('topologyTo')} />
            <div className="min-w-0 flex-1 space-y-1">
              <span className="block break-all font-medium">{label}</span>
              {hasTarget && <span className="block break-words text-xs text-muted-foreground">
                {group.protocols.join(' / ') || group.strategy} · {tr('egressPathCount', { count: group.paths?.length ?? 0 })}
              </span>}
              {!hasTarget && <span className="block text-xs text-muted-foreground">{item.mode}</span>}
            </div>
          </div>
          {hasTarget && !!group.paths?.length && <div className="mt-3 space-y-2 border-t pt-3">
            {group.paths.slice(0, 4).map((path, index) => <div key={`${index}:${path.member}`} className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
              <Badge variant="outline" className="max-w-full break-all">{path.member}</Badge>
              <div className="flex min-w-0 flex-wrap items-center gap-1 text-muted-foreground">
                {path.hops.map((hop, hopIndex) => <span key={hopIndex} className="inline-flex items-center gap-1">
                  {hopIndex > 0 && <ArrowRight className="size-3 shrink-0" aria-label={tr('topologyTo')} />}
                  <span className="whitespace-nowrap">{hop.map(label => label.toUpperCase()).join(' / ') || tr('egressPathUnknownHop')}</span>
                </span>)}
              </div>
              {group.default === path.member && <Badge variant="secondary">{tr('egressPathDefault')}</Badge>}
            </div>)}
            {group.paths.length > 4 && <p className="text-xs text-muted-foreground">
              {tr('topologyMorePaths', { count: group.paths.length - 4 })}
            </p>}
          </div>}
          {(item.missing_group || item.mode === 'unassigned') && <p role="status" className="mt-2 flex items-center gap-2 border-t pt-2 text-xs text-destructive">
            <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
            {item.missing_group ? tr('topologyDangling', { name: item.group_name ?? '' }) : tr('topologyNoRoute')}
          </p>}
          {item.mode === 'anti-dpi-auto' && <p className="mt-2 flex gap-2 border-t pt-2 text-xs text-muted-foreground">
            <Network className="size-3.5 shrink-0" aria-hidden />
            {tr('routeAntiDpiDescription')}
          </p>}
          {item.mode === 'custom' && <p className="mt-2 flex gap-2 border-t pt-2 text-xs text-muted-foreground">
            <Network className="size-3.5 shrink-0" aria-hidden />
            {tr('topologyComplexHint')}
          </p>}
        </div>
      })}
    </div>
  </section>
}

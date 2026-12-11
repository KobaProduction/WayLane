import { ArrowRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslation } from 'react-i18next'
import type { NativeGroup } from './routing-links'

/** A safe ordered path graph: each hop is one actual native chain element.
 * Protocol layers within a hop are displayed together, not as invented hops.
 * Address, credential, TLS material and generated secrets are never projected. */
export function BlazeCoreEgressPaths({ group }: { group: NativeGroup }) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, string | number>) => t(`coreEditor.blaze.${key}`, values)

  return <section className="min-w-0 space-y-3" aria-label={tr('egressPathTitle')}>
    <h4 className="text-sm font-semibold">{tr('egressPathTitle')}</h4>
    {!group.paths?.length && <p className="text-xs text-muted-foreground">{tr('egressPathUnknown')}</p>}
    {group.paths?.map((path, index) => <div key={`${index}:${path.member}`} className="min-w-0 space-y-2 rounded-md border p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <span className="break-all font-medium">{path.member}</span>
        {group.default === path.member && <Badge variant="secondary">{tr('egressPathDefault')}</Badge>}
      </div>
      <div className="min-w-0 overflow-x-auto" role="group" aria-label={tr('egressPathMember', { name: path.member })}>
        <div className="inline-flex min-w-full items-center gap-2 pb-1">
          {path.hops.map((layers, step) => <div key={step} className="inline-flex shrink-0 items-center gap-2">
            {step > 0 && <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-label={tr('topologyTo')} />}
            <div className="min-w-20 rounded-md border bg-muted/40 px-2.5 py-2 text-center">
              <span className="block whitespace-nowrap text-xs font-medium">{layers.length ? layers.map(name => name.toUpperCase()).join(' / ') : tr('egressPathUnknownHop')}</span>
              <span className="block text-[11px] text-muted-foreground">{tr('egressPathHop', { number: step + 1 })}</span>
            </div>
          </div>)}
        </div>
      </div>
    </div>)}
    <p className="text-xs text-muted-foreground">{tr('egressPathProtected')}</p>
  </section>
}

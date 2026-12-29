import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChartNoAxesCombined } from 'lucide-react'
import { RANKING_PAGE_SIZE, TunnelTrafficAmounts, type RankingFilters } from '@/entities/usage-analytics'
import { Button } from '@/shared/ui/button'
import { compactIdentifier } from '@/shared/lib/compact-identifier'
import { useTunnelUsage, type TunnelScope } from '../model/use-node-traffic'

export function Pages({ offset, more, move }: { offset: number; more: boolean; move: (offset: number) => void }) {
  const { t } = useTranslation()
  if (!offset && !more) return null
  return <div className="flex justify-end gap-2 pt-2">
    <Button size="sm" variant="outline" disabled={!offset} onClick={() => move(offset - RANKING_PAGE_SIZE)}>{t('serverStats.previous')}</Button>
    <Button size="sm" variant="outline" disabled={!more} onClick={() => move(offset + RANKING_PAGE_SIZE)}>{t('serverStats.next')}</Button>
  </div>
}

type TunnelProps = { scope: TunnelScope; focus: (filter: Partial<RankingFilters>) => void }

export function TunnelDetails({ scope, focus }: TunnelProps) {
  const [offset, setOffset] = useState(0)
  const { t } = useTranslation()
  const { data, isError } = useTunnelUsage(scope, offset)
  if (isError) return <p role="alert">{t('serverStats.error')}</p>
  if (!data) return <p role="status">{t('statisticsSections.loadingNodeStatus')}</p>
  return <div className="divide-y rounded-md bg-muted/50 px-3 text-sm">
    {!data.rows.length && <p className="py-2 text-muted-foreground">{t('serverStats.noPeers')}</p>}
    {data.rows.map(row => {
      const device = row.device || t('serverStats.device') + ' ' + compactIdentifier(row.device_id)
      const label = t('peerTraffic.peer') + ' ' + compactIdentifier(row.peer_id)
      const peer = { id: row.peer_id, label: device + ' · ' + row.inbound + ' · ' + label }
      return <button key={row.peer_id} type="button" className="flex w-full flex-wrap items-center justify-between gap-2 py-3 text-start hover:text-primary"
        aria-label={t('peerTraffic.chart') + ' ' + peer.label}
        onClick={() => focus({ nodeId: scope.nodeId, subscriptionId: scope.subscriptionId, peer })}>
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <span className="font-medium" title={row.device_id}>{device}</span> · <span className="text-xs text-muted-foreground" title={row.peer_id}>{label}</span>
          <span className="block text-xs text-muted-foreground" title={row.config_id}>{row.configuration ?? compactIdentifier(row.config_id)} / {row.inbound}</span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <TunnelTrafficAmounts {...row} /><ChartNoAxesCombined className="size-4 shrink-0 text-primary" />
        </span>
      </button>
    })}
    <Pages offset={offset} more={data.has_more} move={setOffset} />
  </div>
}

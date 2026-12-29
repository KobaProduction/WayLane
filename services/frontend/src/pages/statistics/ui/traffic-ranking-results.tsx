import { useState } from 'react'
import { compactUuidLabel } from '@/shared/lib/compact-identifier'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import type { RankingFilters, TrafficRanking } from '@/entities/usage-analytics'
import { useAnalyticsPreferences } from '../model/use-statistics-model'
import { palette } from '../model/analytics-view'
import { rankingError, useTrafficRanking, useTrafficHistory, type TrafficScope } from '../model/use-traffic-ranking'
import { RankingHistory } from './traffic-ranking-history'
import { TrafficRows, type RowActions } from './traffic-rows'
import { Pages } from './node-traffic'

type Selected = { id: string; label: string }
type Props = Omit<RowActions, 'compare' | 'selected'> & { lines: boolean; setLines: (lines: boolean) => void; scope: TrafficScope; patch: (change: Partial<RankingFilters>) => void }

function useSeries(selected: Selected[]) {
  const { colorOf, settings, setSettings } = useAnalyticsPreferences(true)
  const used = new Set<string>()
  const comparisons = selected.map(item => {
    const preferred = colorOf(item.id)
    const color = settings.colors[item.id] || (!used.has(preferred) ? preferred : palette.find(c => !used.has(c)) ?? preferred)
    used.add(color)
    return { ...item, color }
  })
  const recolor = (id: string, value: string) => setSettings(old => ({ ...old, colors: { ...old.colors, [id]: value } }))
  return { comparisons, recolor }
}

type SeriesProps = { selected: Selected[]; toggleSeries: (item: Selected) => void }
function Report({ scope, data, patch, selected, toggleSeries, lines, setLines, ...actions }: Props & { data: TrafficRanking } & SeriesProps) {
  const { t, i18n } = useTranslation()
  const { comparisons, recolor } = useSeries(selected)
  const { compare, history, waiting, error } = useTrafficHistory(scope, data, comparisons)
  const group = scope.filters.group
  return <>
    {!!selected.length && <div className="flex flex-wrap items-center gap-2 text-sm">
      {t('trafficView.compare')}
      {comparisons.map(item => <div key={item.id} className="flex max-w-full items-center gap-1 rounded-lg border px-2 py-1">
        <input type="color" className="h-6 w-5 shrink-0 cursor-pointer bg-transparent" value={item.color}
          aria-label={t('statisticsSections.archiveColor', { name: item.label })} onChange={e => recolor(item.id, e.target.value)} />
        <button type="button" className="flex min-w-0 items-center gap-2" onClick={() => toggleSeries(item)}>
          <span className="truncate" title={item.label}>{compactUuidLabel(item.label)}</span><X className="size-3 shrink-0" />
        </button>
      </div>)}
    </div>}
    {error && <p role="alert">{t('serverStats.error')}</p>}
    {waiting && <p role="status">{t('trafficView.loading')}</p>}
    {!data.start && history.start && <p className="text-xs text-muted-foreground">{t('trafficView.window')} {new Date(history.start).toLocaleDateString(i18n.language)} — {history.end && new Date(Date.parse(history.end) - 1).toLocaleDateString(i18n.language)}</p>}
    <RankingHistory changePeriod={scope.filters.span === 'all' ? undefined : period => patch({ period })} lines={lines} setLines={setLines} onDay={(start, end) => patch({ span: 'custom', period: 'hour', start, end })}
      data={data} history={history} compare={compare} now={scope.now} metric={scope.filters.metric} select={metric => patch({ metric })} />
    {!scope.filters.peer && <div className="min-w-0 border-t pt-4">
      <h3 className="mb-2 text-sm font-semibold">{t(group === 'node' ? 'statisticsSections.nodesDirectory' : 'serverStats.subscriptions')} · {data.total_groups}</h3>
      <TrafficRows focusPeer={patch} data={data} scope={scope} {...actions} selected={selected} compare={toggleSeries} />
    </div>}
  </>
}

export function RankingResults({ scope, ...props }: Props) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<Selected[]>([])
  const toggleSeries = (item: Selected) => setSelected(prev => prev.some(s => s.id === item.id)
    ? prev.filter(s => s.id !== item.id) : [...prev, item])
  const key = JSON.stringify([scope.filters, scope.hidden])
  const [page, setPage] = useState({ key, offset: 0 })
  const offset = page.key === key ? page.offset : 0
  const { data, error, invalid } = useTrafficRanking(scope, offset)
  if (invalid) return <p role="alert">{t('trafficView.invalid')}</p>
  if (error) return <p role="alert">{t(rankingError(error))}</p>
  if (!data) return <p role="status" className="py-16 text-center">{t('trafficView.loading')}</p>
  if (!data.sample_count) return <div className="space-y-1 rounded-lg bg-muted/40 px-4 py-12 text-center">
    <p role="status" className="font-medium">{t('serverStats.noTraffic')}</p>
    <p className="text-sm text-muted-foreground">{t('trafficView.empty')}</p>
  </div>
  return <>
    <Report scope={scope} data={data} selected={selected} toggleSeries={toggleSeries} {...props} />
    <Pages more={data.has_more} offset={offset} move={value => setPage({ key, offset: value })} />
  </>
}

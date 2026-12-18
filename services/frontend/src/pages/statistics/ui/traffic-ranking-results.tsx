import { useState } from 'react'
import { Button } from '@/shared/ui/button'
import {
  oppositeTrafficGroup, rankingQuery, RANKING_MAX_EXCLUDED, RANKING_PAGE_SIZE,
  type RankingExclusions, type RankingFilters, type TrafficGroupBy, type TrafficRankingRow, type TrafficRanking,
} from '@/entities/usage-analytics'
import { byteLabel, readableBytes, sharePercent, subscriptionStates } from '../model/traffic-ranking'
import { useTrafficRanking } from '../model/use-traffic-ranking'
import { RankingCoverage, RankingHistory } from './traffic-ranking-history'

type View = { filters: RankingFilters; hidden: RankingExclusions; now: number; revision: number; onHourly: () => void; toggle: (group: TrafficGroupBy, id: string) => void; focus: (group: TrafficGroupBy, id: string) => void }
type Props = View & { parent?: string }
function PageButtons({ offset, more, move }: { offset: number; more: boolean; move: (offset: number) => void }) {
  if (!offset && !more) return null
  return <nav aria-label="Страницы рейтинга" className="flex items-center gap-2 text-sm">
    <Button size="sm" variant="outline" disabled={!offset} onClick={() => move(Math.max(0, offset - RANKING_PAGE_SIZE))}>Назад</Button>
    <span>Страница {1 + offset / RANKING_PAGE_SIZE}</span>
    <Button size="sm" variant="outline" disabled={!more} onClick={() => move(offset + RANKING_PAGE_SIZE)}>Далее</Button>
  </nav>
}

function Amounts({ upload, download, total_bytes }: { upload: string; download: string; total_bytes: string }) {
  return <p className="flex flex-wrap gap-x-4 text-sm">
    <span title={byteLabel(total_bytes)}>Всего: <b>{readableBytes(total_bytes)}</b></span>
    <span title={byteLabel(upload)}>Отправлено: {readableBytes(upload)}</span>
    <span title={byteLabel(download)}>Получено: {readableBytes(download)}</span>
  </p>
}

function TrafficRow({ row, ceiling, view, group, drill }: { row: TrafficRankingRow; ceiling: string; view: View; group: TrafficGroupBy; drill: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const name = row.name || row.id
  const hidden = view.hidden[group].includes(row.id)
  return <li className="min-w-0 space-y-2 rounded border p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      {drill ? <button className="min-w-0 break-all text-left font-medium underline" type="button" aria-expanded={expanded}
        aria-label={'Раскрыть: ' + name} onClick={() => setExpanded(!expanded)}>{name}</button> :
        <span className="min-w-0 break-all font-medium">{name}</span>}
      <div className="flex items-center gap-2">
      <button type="button" className="text-xs underline" onClick={() => view.focus(group, row.id)}>Фильтр по строке</button>
      <button type="button" className="text-xs underline" disabled={!hidden && view.hidden[group].length >= RANKING_MAX_EXCLUDED} onClick={() => view.toggle(group, row.id)}>{hidden ? 'Вернуть' : 'Скрыть'}</button>
      </div>
    </div>
    {row.name && row.name !== row.id && <p className="break-all font-mono text-xs text-muted-foreground">{row.id}</p>}
    {group === 'subscription' && <p className="text-xs">{subscriptionStates[row.status ?? ''] || 'Текущий статус неизвестен'}</p>}
    <Amounts {...row} />
    <div aria-hidden="true" className="h-1 rounded bg-muted"><div className="h-full rounded bg-primary"
      style={{ width: sharePercent(row[view.filters.metric], ceiling) + '%' }} /></div>
    {drill && expanded && <div className="border-l-2 pl-3"><RankingResults {...view} parent={row.id} /></div>}
  </li>
}

function LoadedRows({ view, data, parent }: { view: View; data: TrafficRanking; parent?: string }) {
  const group = parent ? oppositeTrafficGroup(view.filters.group) : view.filters.group
  const caption = group === 'subscription' ? 'Подписки' : 'Ноды'
  const ceiling = { upload: data.total_upload, download: data.total_download, total_bytes: data.total_bytes }[view.filters.metric]
  return <div className="min-w-0 space-y-3">
    <h3 className="text-sm font-semibold">{caption} · {data.total_groups.toLocaleString('ru-RU')}</h3>
    <RankingCoverage data={data} />
    {data.sample_count > 0 && <><Amounts upload={data.total_upload} download={data.total_download} total_bytes={data.total_bytes} />
      <RankingHistory data={data} metric={view.filters.metric} now={view.now} onHourly={view.onHourly} /></>}
    <ol className="space-y-2">{data.rows.map(row => <TrafficRow key={row.id} row={row} group={group} view={view} ceiling={ceiling} drill={!parent} />)}</ol>
  </div>
}

export function RankingResults({ parent, ...view }: Props) {
  const [offset, setOffset] = useState(0)
  const query = rankingQuery(view.filters, view.hidden, offset, view.now, parent)
  const result = useTrafficRanking(query, view.revision)
  if (!query) return <p role="alert">Укажите границы UTC с точностью до часа: конец позже начала и не позже конца текущего часа, интервал не больше 366 дней.</p>
  if (!result) return <p role="status">Загрузка статистики…</p>
  if (result.error || !result.data) return <p role="alert" className="text-destructive">{result.error || 'Нет ответа от сервера.'}</p>
  return <><LoadedRows data={result.data} view={view} parent={parent} />
    <PageButtons offset={offset} more={result.data.has_more} move={setOffset} /></>
}

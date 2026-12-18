import { useState } from 'react'
import { Button } from '@/shared/ui/button'
import type { RankingFilters } from '@/entities/usage-analytics'
import type { NodeTelemetrySummary } from '@/entities/node'
import { metricLabels, subscriptionStates } from '../model/traffic-ranking'

const inputClass = 'mt-1 block max-w-full rounded border bg-background px-2 py-1.5'
type Props = { filters: RankingFilters; patch: (update: Partial<RankingFilters>) => void }
type Choices = Record<string, string>
type NodeChoices = { nodes: NodeTelemetrySummary['nodes'] }

function Choice({ title, value, choices, onChange }: { title: string; value: string; choices: Choices; onChange: (value: string) => void }) {
  return <label className="text-sm">{title}
    <select aria-label={title} className={inputClass} value={value} onChange={event => onChange(event.target.value)}>
      {Object.entries(choices).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
  </label>
}

function WindowControls({ filters: f, patch }: Props) {
  return <>
    <Choice title="Интервал" value={f.span} onChange={span => patch(span === 'today' ? { span, period: 'hour' } : { span })}
      choices={{ '1': 'Последние 24 часа', '7': '7 дней', '30': '30 дней', '90': '90 дней', today: 'Сегодня (UTC)', custom: 'Свой интервал', all: 'Всё время' }} />
    {f.span === 'custom' && <>
      <label className="text-sm">С (UTC)<input type="datetime-local" step="3600" className={inputClass}
        value={f.start} onChange={e => patch({ start: e.target.value })} /></label>
      <label className="text-sm">До, не включая (UTC)<input type="datetime-local" step="3600" className={inputClass}
        value={f.end} onChange={e => patch({ end: e.target.value })} /></label>
    </>}
    {f.span !== 'all' && <Choice title="Шаг истории" value={f.period} onChange={v => patch({ period: v as RankingFilters['period'] })}
      choices={{ day: 'Дни UTC', hour: 'Часы UTC' }} />}
  </>
}

const uuidPattern = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'

function EntityFilters({ filters, patch, nodes }: Props & NodeChoices) {
  const [nodeId, setNode] = useState(filters.nodeId)
  const [subscriptionId, setSubscription] = useState(filters.subscriptionId)
  return <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
    event.preventDefault()
    patch({ nodeId: nodeId.toLowerCase(), subscriptionId: subscriptionId.toLowerCase() })
  }}>
    {!!nodes.length && <label className="text-sm">Нода<select className={inputClass} value={nodeId}
      onChange={event => setNode(event.target.value)}><option value="">Все ноды</option>
      {nodeId && !nodes.some(node => node.node_uuid === nodeId) && <option value={nodeId}>{nodeId}</option>}
      {nodes.map(node => <option key={node.node_uuid} value={node.node_uuid}>{node.display_name || node.node_uuid}</option>)}
    </select></label>}
    <label className="text-sm">UUID подписки<input className={inputClass} pattern={uuidPattern} autoComplete="off"
      value={subscriptionId} onChange={event => setSubscription(event.target.value.trim())} /></label>
    <label className="text-sm">UUID ноды<input className={inputClass} pattern={uuidPattern} autoComplete="off"
      value={nodeId} onChange={event => setNode(event.target.value.trim())} /></label>
    <Button size="sm" variant="outline" type="submit">Применить UUID</Button>
  </form>
}

export function RankingControls({ filters: f, patch, nodes }: Props & NodeChoices) {
  return <><div className="flex flex-wrap items-end gap-3">
    <Choice title="Просмотр" value={f.group} choices={{ subscription: 'Подписки → ноды', node: 'Ноды → подписки' }}
      onChange={v => patch({ group: v as RankingFilters['group'] })} />
    <Choice title="Показатель рейтинга" value={f.metric} choices={metricLabels}
      onChange={v => patch({ metric: v as RankingFilters['metric'] })} />
    <WindowControls filters={f} patch={patch} />
    <Choice title="Текущий статус подписки" value={f.status} onChange={status => patch({ status })}
      choices={{ '': 'Все', ...subscriptionStates }} />
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.include}
      onChange={e => patch({ include: e.target.checked })} />Временно включить скрытые</label>
  </div><EntityFilters filters={f} patch={patch} nodes={nodes} /></>
}

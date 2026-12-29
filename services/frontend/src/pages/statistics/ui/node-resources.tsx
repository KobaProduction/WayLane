import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState } from 'react'
import { Cpu, MemoryStick, ArrowDown, ArrowUp } from 'lucide-react'
import { wssObservationState, WSS_OBSERVATION_MAX_AGE_MS } from '@/entities/node'
import { formatBytes } from '@/shared/lib/formatByte'
import { compactIdentifier } from '@/shared/lib/compact-identifier'
import { Card } from '@/shared/ui/card'
import { cn } from '@/shared/lib/utils'
import type { ServerObservation } from '../model/use-node-traffic'

function storage(total?: number | null, free?: number | null) {
  if (!total || free == null || free < 0 || free > total) return {}
  return { percent: 100 * (total - free) / total, detail: formatBytes(total - free, 1) + ' / ' + formatBytes(total, 1) }
}

export function recentReport(node: ServerObservation, checkedAt: number | null, now: number) {
  const received = node.machine_metrics_received_at
  return wssObservationState(node, checkedAt, now) === 'recent' && !!received &&
    now - Date.parse(received) < WSS_OBSERVATION_MAX_AGE_MS
}

type FleetProps = {
  nodes: ServerObservation[]
  current: ServerObservation
  select: (id: string) => void
  checkedAt: number | null
  now: number
}

function pct(value: number | null | undefined) {
  return value == null ? '—' : Math.round(value) + '%'
}

export function FleetComparison({ nodes, current, select, checkedAt, now }: FleetProps) {
  const { t } = useTranslation()
  const grid = 'grid grid-cols-[minmax(0,1fr)_3rem_4rem] items-center gap-2 px-3 py-2 text-end sm:grid-cols-[minmax(0,1fr)_6rem_6rem]'
  return <div className="max-h-64 divide-y overflow-auto rounded-lg border text-sm tabular-nums">
    <div className={cn(grid, 'sticky top-0 bg-muted text-xs text-muted-foreground')}>
      <span className="text-start">{t('serverStats.server')}</span><span>CPU</span>
      <span>{t('serverStats.ram')}</span>
    </div>
    {nodes.map(node => <button type="button" key={node.node_uuid} aria-pressed={node.node_uuid === current.node_uuid}
      onClick={() => select(node.node_uuid)} className={cn(grid, 'w-full hover:bg-muted/70 aria-pressed:bg-primary/10')}>
      <span className="truncate text-start" title={node.node_uuid}>{node.display_name || compactIdentifier(node.node_uuid)}</span>
      {recentReport(node, checkedAt, now) ? <>
        <span>{pct(node.cpu_percent)}</span>
        <span>{pct(storage(node.memory_total_bytes, node.memory_available_bytes).percent)}</span>
      </> : <span className="col-span-2 truncate text-xs text-muted-foreground">{t('nodes.workspace.connection.' + wssObservationState(node, checkedAt, now))}</span>}
    </button>)}
  </div>
}

type Snapshot = { time: number; up: bigint; down: bigint }

function useCoreSpeed(node: ServerObservation, fresh: boolean) {
  const previous = useRef<Snapshot | null>(null)
  const [rate, setRate] = useState<{ up: number; down: number }>()
  const { machine_metrics_received_at: at, total_uplink: up, total_downlink: down } = node
  useEffect(() => {
    const last = previous.current
    const next = fresh && at && up != null && down != null ? { time: Date.parse(at), up: BigInt(up), down: BigInt(down) } : null
    if (next && last && next.time === last.time) return
    previous.current = next
    if (!last || !next || next.time < last.time || next.time - last.time > WSS_OBSERVATION_MAX_AGE_MS ||
      next.up < last.up || next.down < last.down) return setRate(undefined)
    const seconds = (next.time - last.time) / 1000
    setRate({ up: Number(next.up - last.up) / seconds, down: Number(next.down - last.down) / seconds })
  }, [at, fresh, up, down])
  return fresh ? rate : undefined
}

export function NodeResources({ node, fresh }: { node: ServerObservation; fresh: boolean }) {
  const { t } = useTranslation()
  const ram = storage(node.memory_total_bytes, fresh ? node.memory_available_bytes : null)
  const rate = useCoreSpeed(node, fresh)
  return <Card className="flex flex-row flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm tabular-nums">
    <span className="flex items-center gap-2"><Cpu className="size-4 text-muted-foreground" />CPU <b>{pct(fresh ? node.cpu_percent : null)}</b></span>
    <span className="flex items-center gap-2" title={ram.detail}><MemoryStick className="size-4 text-muted-foreground" />
      {t('serverStats.ram')} <b>{pct(ram.percent)}</b></span>
    <span className="flex flex-wrap items-center gap-2 sm:ms-auto">
      {t('trafficView.speed')}
      <ArrowDown className="size-4 text-blue-500" aria-label={t('serverStats.download')} /><b>{rate ? formatBytes(rate.down, 1) + t('trafficView.perSecond') : '—'}</b>
      <ArrowUp className="size-4 text-teal-500" aria-label={t('serverStats.upload')} /><b>{rate ? formatBytes(rate.up, 1) + t('trafficView.perSecond') : '—'}</b>
    </span>
  </Card>
}

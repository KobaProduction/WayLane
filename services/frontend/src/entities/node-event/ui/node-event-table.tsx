import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nodeEventTimestamp } from '../model/node-event-time'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'

export type NodeControlEvent = {
  event_uuid: string
  timestamp: string
  kind: string
  status: string | null
  core_id: string | null
  generation: number | null
}

export const NODE_EVENT_LIMIT = 500
export const EVENT_CATEGORIES = ['changes', 'all', 'connection', 'errors'] as const
export type EventCategory = typeof EVENT_CATEGORIES[number]

export function eventCategory(value: string | null): EventCategory {
  return EVENT_CATEGORIES.find(category => category === value) ?? 'changes'
}

export function isConnectionEvent(event: NodeControlEvent) {
  return event.kind === 'connected' || event.kind === 'disconnected'
}

export function isErrorEvent(event: NodeControlEvent) {
  return event.kind === 'node_error' || event.status === 'error' || event.status === 'requires_restart'
}

export function matchesEventCategory(event: NodeControlEvent, category: EventCategory) {
  if (category === 'all') return true
  if (category === 'connection') return isConnectionEvent(event)
  if (category === 'errors') return isErrorEvent(event)
  return !isConnectionEvent(event) || isErrorEvent(event)
}

/** The preview is intentionally a bounded, deduplicated view, not the audit history. */
export function previewNodeEvents(events: readonly NodeControlEvent[], limit = 5) {
  const seen = new Set<string>()
  const rows: NodeControlEvent[] = []
  for (const event of events) {
    if (!matchesEventCategory(event, 'changes')) continue
    const key = JSON.stringify([event.kind, event.core_id, event.generation, event.status])
    if (seen.has(key)) continue
    seen.add(key)
    rows.push(event)
    if (rows.length >= limit) break
  }
  return rows
}

export function eventCoreName(core: string | null) {
  return ({ 'xray/default': 'Xray', 'awg/default': 'AmneziaWG / WireGuard',
    'blazecore/default': 'BlazeCore' } as Record<string, string>)[core ?? ''] ?? core ?? '—'
}

export function nodeEventPage(events: readonly NodeControlEvent[], page: number, size: number) {
  const pages = Math.max(1, Math.ceil(events.length / size))
  const current = Math.max(0, Math.min(page, pages - 1))
  return { rows: events.slice(current * size, (current + 1) * size), current, pages }
}

interface EventRowProps {
  event: NodeControlEvent
  details: boolean
  open: boolean
  toggle: () => void
}

function eventTime(timestamp: string, language?: string) {
  const parsed = nodeEventTimestamp(timestamp)
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString(language) : '—'
}

function NodeEventRow({ event, details, open, toggle }: EventRowProps) {
  const { t, i18n } = useTranslation()
  const tr = (key: string) => t('nodes.eventTable.' + key)
  return <>
    <TableRow>
      <TableCell className="whitespace-nowrap py-1.5 text-xs tabular-nums text-muted-foreground"><time dateTime={event.timestamp}>{eventTime(event.timestamp, i18n.resolvedLanguage)}</time></TableCell>
      <TableCell className="py-1.5 text-sm">{t('nodes.eventTable.kind.' + event.kind, { defaultValue: event.kind })}</TableCell>
      <TableCell className="py-1.5 text-xs">{eventCoreName(event.core_id)}</TableCell>
      <TableCell className="py-1.5 whitespace-nowrap">
        {event.status ? <Badge variant={isErrorEvent(event) ? 'red' : event.status === 'pending' ? 'yellow' : 'outline'}>
          {t('nodes.eventTable.status.' + event.status, { defaultValue: event.status })}
        </Badge> : '—'}
      </TableCell>
      {details && <TableCell className="py-1 text-end">
        <Button variant="ghost" size="sm" className="h-7 px-2" aria-label={tr('details')} aria-expanded={open}
          onClick={toggle}>…</Button>
      </TableCell>}
    </TableRow>
    {details && open && <TableRow><TableCell colSpan={5} className="bg-muted/30 py-2">
      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-muted-foreground">{tr('eventCode')}</dt><dd className="break-all font-mono">{event.kind}</dd>
        <dt className="text-muted-foreground">{tr('statusCode')}</dt><dd className="break-all font-mono">{event.status ?? '—'}</dd>
        <dt className="text-muted-foreground">{tr('core')}</dt><dd className="break-all font-mono">{event.core_id ?? '—'}</dd>
        <dt className="text-muted-foreground">{tr('generation')}</dt><dd>{event.generation ?? '—'}</dd>
      </dl>
    </TableCell></TableRow>}
  </>
}

/** Shared compact history presentation; event outcomes are historical, never live state. */
export function NodeEventTable({ events, details = false }: { events: readonly NodeControlEvent[]; details?: boolean }) {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.eventTable.' + key)
  const [expanded, setExpanded] = useState<string | null>(null)
  return <div className="min-w-0 overflow-hidden rounded-md border">
    <Table className={details ? 'min-w-[590px]' : 'min-w-[420px]'} aria-label={tr('table')}>
      <TableHeader><TableRow className="hover:bg-transparent">
        <TableHead className="h-8 whitespace-nowrap">{tr('time')}</TableHead>
        <TableHead className="h-8">{tr('event')}</TableHead>
        <TableHead className="h-8">{tr('core')}</TableHead>
        <TableHead className="h-8">{tr('result')}</TableHead>
        {details && <TableHead className="h-8 w-10"><span className="sr-only">{tr('details')}</span></TableHead>}
      </TableRow></TableHeader>
      <TableBody>{events.map(event => (
        <NodeEventRow event={event} key={event.event_uuid} details={details} open={expanded === event.event_uuid}
          toggle={() => setExpanded(expanded === event.event_uuid ? null : event.event_uuid)} />
      ))}</TableBody>
    </Table>
  </div>
}

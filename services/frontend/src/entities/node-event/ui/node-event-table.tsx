import { CircleAlert, CircleCheck, Info } from 'lucide-react'
import { eventReason, followUpKey } from '../model/event-reason'
import { useTranslation } from 'react-i18next'
import { nodeEventTimestamp } from '../model/node-event-time'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Badge, badgeVariants } from '@/shared/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/shared/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'

import type { NodeControlEvent } from '../model/event-record'
export type { NodeControlEvent } from '../model/event-record'

export const EVENT_CATEGORIES = ['changes', 'all', 'connection', 'errors'] as const
export type EventCategory = typeof EVENT_CATEGORIES[number]

export function eventCategory(value: string | null): EventCategory {
  return EVENT_CATEGORIES.find(category => category === value) ?? 'changes'
}

type CategorySelectProps = {
  value: EventCategory
  onValueChange: (value: EventCategory) => void
}

export function EventCategorySelect({ value, onValueChange }: CategorySelectProps) {
  const { t } = useTranslation()
  return <Select value={value} onValueChange={next => onValueChange(eventCategory(next))}>
    <SelectTrigger aria-label={t('nodes.eventTable.categoryLabel')} className="min-w-0 sm:w-auto"><SelectValue /></SelectTrigger>
    <SelectContent>
      {EVENT_CATEGORIES.map(key => <SelectItem key={key} value={key}>{t('nodes.eventTable.category.' + key)}</SelectItem>)}
    </SelectContent>
  </Select>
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

function eventTime(timestamp: string, language?: string) {
  const parsed = nodeEventTimestamp(timestamp)
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString(language) : '—'
}

function resultColor(event: NodeControlEvent) {
  if (event.status === 'pending') return 'yellow'
  return ['running', 'accepted', 'connected'].includes(event.status ?? '') ? 'green' : 'outline'
}

type EventProps = { event: NodeControlEvent; history: readonly NodeControlEvent[] }

function FailureDetails({ event, history }: EventProps) {
  const { t, i18n } = useTranslation()
  const { code, related, next } = eventReason(event, history)
  const reason = code ?? related
  const restart = event.status === 'requires_restart'
  const hint = next ? t('nodeEventDetails.' + followUpKey(next), { time: eventTime(next.timestamp, i18n.resolvedLanguage) })
    : t(restart ? 'nodeEventDetails.restartHint' : 'nodeEventDetails.check')
  return <div className="min-w-0 space-y-3 text-sm">
    {!code && <p>{t('nodeEventDetails.missing')}</p>}
    {reason && <div className="space-y-1.5">
      {related && <p className="text-xs font-medium text-muted-foreground">{t('nodeEventDetails.related')}</p>}
      <p>{t('nodeEventDetails.cause.' + reason, { defaultValue: t('nodeEventDetails.missing') })}</p>
      <code className="inline-block max-w-full select-all break-all rounded bg-muted px-2 py-1 text-xs" dir="ltr">{reason}</code>
    </div>}
    <p className="flex items-start gap-2 border-t pt-3 text-sm text-muted-foreground">
      {next && <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />}{hint}
    </p>
  </div>
}

function EventOutcome({ event, history, title }: EventProps & { title: string }) {
  const { t, i18n } = useTranslation()
  const failed = isErrorEvent(event)
  if (!event.status && !failed) return <span className="max-sm:hidden">—</span>
  const label = t('nodes.eventTable.status.' + (event.status ?? 'error'), { defaultValue: t('nodes.workspace.unknown') })
  if (!failed) return <Badge variant={resultColor(event)}>{label}</Badge>
  const context = [event.core_id && eventCoreName(event.core_id), title, eventTime(event.timestamp, i18n.resolvedLanguage)]
  return <Dialog>
    <DialogTrigger asChild>
      <button type="button" className={badgeVariants({ variant: 'red', className: 'cursor-pointer gap-1 whitespace-normal py-0.5 hover:underline' })}>
        {label}<Info aria-hidden="true" className="size-3 shrink-0" />
      </button>
    </DialogTrigger>
    <DialogContent className="max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-lg text-start">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><CircleAlert aria-hidden="true" className="size-5 shrink-0 text-destructive" />{t('nodeEventDetails.details')}</DialogTitle>
        <DialogDescription>{context.filter(Boolean).join(' · ')}</DialogDescription>
      </DialogHeader>
      <FailureDetails event={event} history={history} />
    </DialogContent>
  </Dialog>
}

function NodeEventRow({ event, history }: EventProps) {
  const { t, i18n } = useTranslation()
  const fallback = t('nodes.workspace.unknown')
  const kind = t('nodes.eventTable.kind.' + event.kind, { defaultValue: fallback })
  const title = event.operation ? t('nodeEventDetails.operation.' + event.operation, { defaultValue: kind }) : kind
  return <TableRow className="max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:py-2 max-sm:[&>td]:py-0.5">
    <TableCell className="py-1.5 text-xs tabular-nums text-muted-foreground sm:whitespace-nowrap"><time dateTime={event.timestamp}>{eventTime(event.timestamp, i18n.resolvedLanguage)}</time></TableCell>
    <TableCell className="py-1.5 text-sm max-sm:col-start-1 max-sm:row-start-2">{title}</TableCell>
    <TableCell className="py-1.5 text-xs max-sm:col-start-2 max-sm:row-start-1 max-sm:text-end">{event.core_id ? eventCoreName(event.core_id) : <span className="max-sm:hidden">—</span>}</TableCell>
    <TableCell className="py-1.5 max-sm:col-start-2 max-sm:row-start-2 max-sm:max-w-32 max-sm:text-end sm:whitespace-nowrap">
      <EventOutcome event={event} history={history} title={title} />
    </TableCell>
  </TableRow>
}

/** Shared compact history presentation; event outcomes are historical, never live state. */
export function NodeEventTable({ events, history = events }: { events: readonly NodeControlEvent[]; history?: readonly NodeControlEvent[] }) {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.eventTable.' + key)
  return <div className="min-w-0 overflow-hidden rounded-md border">
    <Table className="max-sm:block sm:min-w-[420px]" aria-label={tr('table')}>
      <TableHeader className="max-sm:sr-only"><TableRow className="hover:bg-transparent">
        <TableHead className="h-8 whitespace-nowrap">{tr('time')}</TableHead>
        <TableHead className="h-8">{tr('event')}</TableHead>
        <TableHead className="h-8">{tr('core')}</TableHead>
        <TableHead className="h-8">{tr('result')}</TableHead>
      </TableRow></TableHeader>
      <TableBody className="max-sm:block">{events.map(event => (
        <NodeEventRow event={event} history={history} key={event.event_uuid} />
      ))}</TableBody>
    </Table>
  </div>
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/shared/ui/button'
import { useTranslation } from 'react-i18next'
import { $fetch } from '@/shared/api/http'

import { Link } from 'react-router'
import { NodeEventTable, previewNodeEvents, type NodeControlEvent } from './node-event-table'
export type { NodeControlEvent } from './node-event-table'

type EventResponse = { node_uuid: string; events: NodeControlEvent[] }

const titles: Record<string, string> = {
  connected: 'WSS-соединение зарегистрировано',
  disconnected: 'Отключение WSS зарегистрировано',
  approved: 'Регистрация Node подтверждена',
  revoked: 'Регистрация Node отозвана',
  desired_queued: 'Команда поставлена в очередь',
  xray_result: 'Node сообщила результат Xray',
  awg_result: 'Node сообщила результат AWG',
  node_error: 'Сообщение об ошибке Node',
}

export function nodeControlEventTitle(kind: string): string {
  return titles[kind] ?? 'Событие управления Node'
}

export function mostRecentConnectionEvent(events: readonly NodeControlEvent[]): NodeControlEvent | null {
  return events.find(event => event.kind === 'connected' || event.kind === 'disconnected') ?? null
}

/** One explicit event read per diagnostics visit; no streaming or implicit polling. */
export function NodeControlEvents({ nodeUuid, allowed }: { nodeUuid: string; allowed: boolean }) {
  return allowed ? <ControlEventPreview key={nodeUuid} nodeUuid={nodeUuid} /> : null
}

function ControlEventPreview({ nodeUuid }: { nodeUuid: string }) {
  const { t, i18n } = useTranslation()
  const [events, setEvents] = useState<NodeControlEvent[] | null>(null)
  const [readAt, setReadAt] = useState<Date | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const revision = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++revision.current
    const isCurrent = () => request === revision.current
    setLoading(true)
    setError(false)
    try {
      const result = await $fetch<EventResponse>(`/api/node-registry/nodes/${encodeURIComponent(nodeUuid)}/events?limit=50`)
      if (!isCurrent()) return
      if (result.node_uuid !== nodeUuid || !Array.isArray(result.events) || result.events.length > 50) throw new Error('Invalid event preview')
      setEvents(result.events)
      setReadAt(new Date())
    } catch {
      if (isCurrent()) setError(true)
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }, [nodeUuid])

  useEffect(() => {
    void refresh()
    return () => { revision.current += 1 }
  }, [refresh])

  const preview = previewNodeEvents(events ?? [])
  return <section className="min-w-0 space-y-2" aria-label={t('nodes.eventTable.recent')}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{t('nodes.eventTable.recent')}</h3>
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={loading} onClick={() => void refresh()}>
          {t('nodes.workspace.refresh')}
        </Button>
        <Button asChild size="sm" variant="outline"><Link to={'/nodes/logs?node=' + encodeURIComponent(nodeUuid) + '&category=all'}>{t('nodes.controlJournal.openWindow')}</Link></Button>
      </div>
    </div>
    {loading && !events && <p role="status" className="text-sm text-muted-foreground">{t('nodes.controlEvents.loading')}</p>}
    {error && <p role="alert" className="break-words text-sm text-destructive">{t(events ? 'nodes.controlJournal.stalePreview' : 'nodes.controlJournal.readFailed')}</p>}
    {events && <>
      {preview.length ? <NodeEventTable events={preview} /> :
        <p className="text-sm text-muted-foreground">{t('nodes.eventTable.noChanges')}</p>}
      <p className="text-xs text-muted-foreground">{t('nodes.eventTable.previewHint')}{readAt && ' · ' + readAt.toLocaleTimeString(i18n.resolvedLanguage)}</p>
    </>}
  </section>
}

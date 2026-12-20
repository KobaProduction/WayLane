import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from 'lucide-react'
import { NODE_CORES, confirmedRunning, type ServerAssignment } from '@/entities/node'
import { EventCategorySelect, eventCategory, matchesEventCategory, nodeEventPage, NodeEventTable, useNodeEventSnapshot } from '@/entities/node-event'
import { CoreLogs } from '@/features/manage-server-runtime'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Button } from '@/shared/ui/button'

export function NodeEvents({ uuid }: { uuid: string }) {
  const { t } = useTranslation()
  const { snapshot, phase, refresh } = useNodeEventSnapshot(true, uuid)
  const [category, choose] = useState(eventCategory('all'))
  const [page, setPage] = useState(0)
  const events = snapshot?.events.filter(event => matchesEventCategory(event, category)) ?? []
  const { current, pages, rows } = nodeEventPage(events, page, 25)
  return <section className="min-w-0 space-y-3">
    <div className="flex items-center justify-between gap-2">
      <EventCategorySelect value={category} onValueChange={value => { choose(value); setPage(0) }} />
      <Button size="sm" variant="outline" disabled={phase === 'loading'} onClick={() => void refresh()}>
        <RefreshCw />{t('nodes.workspace.refresh')}
      </Button>
    </div>
    {phase === 'error' && <p role="alert">{t(snapshot ? 'nodes.controlJournal.staleSnapshot' : 'nodes.controlJournal.readFailed')}</p>}
    {phase === 'loading' && !snapshot && <p role="status">{t('nodes.workspace.loading')}</p>}
    {phase === 'ready' && !rows.length && <p role="status">{t('nodes.controlJournal.noMatches')}</p>}
    {!!rows.length && <NodeEventTable events={rows} history={snapshot?.events} />}
    {pages > 1 && <div className="flex items-center justify-end gap-3 text-sm">
      <Button size="sm" variant="outline" disabled={!current} onClick={() => setPage(current - 1)}>{t('nodes.controlJournal.previous')}</Button>
      <span>{current + 1} / {pages}</span>
      <Button size="sm" variant="outline" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>{t('nodes.controlJournal.next')}</Button>
    </div>}
  </section>
}

export function NodeCoreLogs({ rows, pending }: { rows: ServerAssignment[]; pending: boolean }) {
  const { t } = useTranslation()
  const [engine, setEngine] = useState('')
  const running = rows.filter(confirmedRunning)
  const current = running.find(row => row.engine === engine) ?? running[0]
  if (!current) return <p role="status" className="text-sm text-muted-foreground">{t(pending ? 'nodes.workspace.loading' : 'serverInfo.notRunning')}</p>
  return <div className="min-w-0 space-y-3">
    {running.length > 1 && <Select value={current.engine} onValueChange={setEngine}>
      <SelectTrigger aria-label={t('nodes.workspace.core')} className="sm:max-w-xs"><SelectValue /></SelectTrigger>
      <SelectContent>
        {running.map(row => <SelectItem key={row.engine} value={row.engine}>
          {NODE_CORES.find(core => core.id === row.engine)?.name} {row.core_version}
        </SelectItem>)}
      </SelectContent>
    </Select>}
    <CoreLogs row={current} compact={running.length > 1} />
  </div>
}

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pause, Play, RefreshCw } from 'lucide-react'
import { NODE_CORES, type ServerAssignment } from '@/entities/node'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { groupCoreEvents, type CoreEvent } from '../model/group-core-events'
import { useCoreLogs } from '../model/use-core-logs'

function LogLines({ lines, phase }: { lines: CoreEvent[]; phase: string }) {
  const { t, i18n } = useTranslation()
  const output = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    const view = output.current
    if (view && follow.current) view.scrollTop = view.scrollHeight
  }, [lines])
  return <div ref={output} role="log" aria-live="off" tabIndex={0} dir="ltr"
    onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28 }}
    className="min-h-56 max-h-[60vh] overflow-auto rounded-lg bg-zinc-950 px-4 py-3 font-mono text-xs leading-6 text-zinc-100">
    {!lines.length && <span className="text-zinc-400">{t(phase === 'loading' ? 'nodes.workspace.loading' : 'runtime.empty')}</span>}
    {groupCoreEvents(lines).map((line, index) => <div key={line.time + index} className="grid grid-cols-[auto_auto_minmax(0,1fr)] gap-x-2 sm:grid-cols-[auto_4rem_1fr] sm:gap-x-3">
      <time dateTime={line.time} title={new Date(line.time).toLocaleString(i18n.language)} className="tabular-nums text-zinc-400">
        {new Date(line.time).toLocaleTimeString(i18n.language, { hour12: false })}
      </time>
      <span className={line.level === 'error' ? 'text-red-300' : line.level === 'warning' ? 'text-amber-300' : 'text-sky-300'}>{line.level.toUpperCase()}</span>
      <span dir="auto" className="break-words">{t('runtime.event_' + line.event)}{line.count > 1 && <span className="ms-2 text-zinc-400">×{line.count}</span>}</span>
    </div>)}
  </div>
}

type ViewerProps = { row: ServerAssignment; compact?: boolean }

function LogViewer({ row, compact }: ViewerProps) {
  const { t } = useTranslation()
  const { lines, phase, paused, toggle, retry } = useCoreLogs(row)
  const [level, setLevel] = useState('all')
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const shown = lines.filter(item => (level === 'all' || level === item.level) &&
    t('runtime.event_' + item.event).toLowerCase().includes(term))
  return <section className="min-w-0 space-y-3 rounded-xl border p-4">
    {!compact && <h2 className="font-medium">{NODE_CORES.find(core => core.id === row.engine)?.name} {row.core_version}</h2>}
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <div className="col-span-2 min-w-0 sm:col-span-1">
        <Input value={search} onChange={event => setSearch(event.target.value)}
          aria-label={t('runtime.search')} placeholder={t('runtime.search')} />
      </div>
      <Select value={level} onValueChange={setLevel}>
        <SelectTrigger aria-label={t('runtime.level')} className="w-full sm:w-40"><SelectValue /></SelectTrigger>
        <SelectContent>{['all', 'error', 'warning', 'info', 'debug'].map(item =>
          <SelectItem key={item} value={item}>{item === 'all' ? t('runtime.all') : item.toUpperCase()}</SelectItem>)}</SelectContent>
      </Select>
      <Button variant="outline" size="sm" onClick={toggle}>
        {paused ? <Play /> : <Pause />}{t(paused ? 'runtime.resume' : 'runtime.pause')}
      </Button>
    </div>
    {!paused && (phase === 'failed' || phase === 'lost') && <div role="status" className="flex items-center gap-3 text-sm text-amber-600">
      {t(phase === 'lost' ? 'runtime.reconnecting' : 'runtime.logError')}
      <Button variant="ghost" size="sm" onClick={retry}><RefreshCw />{t('nodes.workspace.refresh')}</Button>
    </div>}
    <LogLines lines={shown} phase={phase} />
  </section>
}

export function CoreLogs({ row, compact }: ViewerProps) {
  return <LogViewer key={[row.node_uuid, row.engine, row.generation].join('/')} row={row} compact={compact} />
}

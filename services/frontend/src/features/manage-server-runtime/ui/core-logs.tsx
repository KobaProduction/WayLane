import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { NODE_CORES, type ServerAssignment } from '@/entities/node'
import { Button } from '@/shared/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { runCommand } from '../api/core-command'

export function CoreLogs({ row }: { row: ServerAssignment }) {
  const { t } = useTranslation()
  const [auto, setAuto] = useState(true)
  const [level, setLevel] = useState('all')
  const logs = useQuery({
    queryKey: ['core-logs', row.node_uuid, row.engine, row.generation],
    queryFn: ({ signal }) => runCommand({ uuid: row.node_uuid, operation: 'logs',
      target: { engine: row.engine, expected_generation: row.generation } }, signal),
    refetchInterval: auto ? 10000 : false, retry: false, refetchOnWindowFocus: false, gcTime: 0,
  })
  const events = logs.data?.filter(item => level === 'all' || level === item.level)
  return <section className="space-y-3 rounded-xl border p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="me-auto font-medium">{NODE_CORES.find(core => core.id === row.engine)?.name} {row.core_version}</h2>
      <Select value={level} onValueChange={setLevel}>
        <SelectTrigger aria-label={t('runtime.level')} className="w-40"><SelectValue /></SelectTrigger>
        <SelectContent>{['all', 'error', 'warning', 'info', 'debug'].map(item =>
          <SelectItem key={item} value={item}>{item === 'all' ? t('runtime.all') : item.toUpperCase()}</SelectItem>)}</SelectContent>
      </Select>
      <Button variant="outline" size="sm" aria-pressed={auto} onClick={() => setAuto(!auto)}>{t('runtime.auto')}</Button>
      <Button variant="outline" size="sm" disabled={logs.isFetching} onClick={() => void logs.refetch()}>{t('nodes.workspace.refresh')}</Button>
    </div>
    <p className="text-xs text-muted-foreground">{t('runtime.safeLogs')}</p>
    <div className="max-h-96 overflow-auto rounded-lg bg-zinc-950 p-3 font-mono text-xs leading-6 text-zinc-100" role="log">
      {logs.isPending && t('nodes.workspace.loading')}
      {logs.isError && <p className="text-red-300">{t('nodes.details.loadFailed')}</p>}
      {logs.isSuccess && !events?.length && t('runtime.empty')}
      {events?.map((event, index) => <div key={index} className="flex gap-3">
        <time className="text-zinc-400">{new Date(event.time).toLocaleString()}</time>
        <span className={event.level === 'error' ? 'text-red-300' : 'text-sky-300'}>{event.level.toUpperCase()}</span>
        {t('runtime.event_' + event.event)}
      </div>)}
    </div>
  </section>
}

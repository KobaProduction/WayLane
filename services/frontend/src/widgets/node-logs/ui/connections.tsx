import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import type { Connection, ConnectionSnapshot as Snapshot, ServerAssignment } from '@/entities/node'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { connectionRows, subscriptionCount } from '../model/connection-snapshot'
import { useConnections } from '../model/use-connections'

const pageSize = 25

function ConnectionRow({ item, owner }: { item: Connection; owner?: string | null }) {
  const { t } = useTranslation()
  const stamp = item.at ?? item.last_seen
  return <li className="grid min-w-0 gap-1 py-3 text-sm sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-center sm:gap-4">
    <div className="min-w-0">
      <Link to={'/subscriptions?subscription=' + encodeURIComponent(item.subscription)} className="break-all font-mono text-xs text-primary hover:underline">
        <bdi>{item.subscription}</bdi>
      </Link>
      {owner && <div className="truncate text-xs text-muted-foreground">{t('subscriptionActions.owner')} · {owner}</div>}
    </div>
    <div className="flex flex-wrap items-center gap-x-2">
      {item.ip && <bdi className="break-all font-mono text-xs">{item.ip}</bdi>}
      {item.inbound && <bdi className="break-all text-xs">{item.inbound}</bdi>}
      {item.sessions != null && item.event !== 'offline' && <span>{t('connections.sessions', { count: item.sessions })}</span>}
      {item.network && <span className="text-xs uppercase text-muted-foreground">{item.network}</span>}
    </div>
    <div className="flex flex-wrap items-center gap-2 text-xs sm:justify-end">
      {item.event && <span>{t('connections.' + item.event)}</span>}
      {stamp && <time className="tabular-nums text-muted-foreground" dateTime={new Date(stamp * 1000).toISOString()}>
        {new Date(stamp * 1000).toLocaleTimeString()}
      </time>}
    </div>
  </li>
}

function ConnectionList({ data, history, search }: { data: Snapshot; history: boolean; search: string }) {
  const { t } = useTranslation()
  const [index, setIndex] = useState(0)
  const rows = connectionRows(data, history, search)
  const pages = Math.ceil(rows.length / pageSize)
  const page = Math.min(index, Math.max(0, pages - 1))
  if (!history && !data.online) return <p role="status">{t(data.fresh ? 'connections.noStats' : 'connections.stale')}</p>
  if (!rows.length) return <p role="status" className="py-6 text-center text-sm text-muted-foreground">
    {t(search.trim() ? 'connections.noMatches' : history ? 'connections.noEvents' : 'connections.empty')}
  </p>
  return <>
    <ul className="divide-y">
      {rows.slice(page * pageSize, (page + 1) * pageSize).map((item, i) =>
        <ConnectionRow key={[item.subscription, item.ip, item.inbound, item.at, i].join('/')} item={item} owner={data.owners[item.subscription]} />)}
    </ul>
    {pages > 1 && <div className="flex items-center justify-end gap-2 text-xs">
      <Button variant="outline" size="sm" disabled={!page} onClick={() => setIndex(page - 1)}>{t('nodes.controlJournal.previous')}</Button>
      <span>{page + 1}/{pages}</span>
      <Button variant="outline" size="sm" disabled={page + 1 === pages} onClick={() => setIndex(page + 1)}>{t('nodes.controlJournal.next')}</Button>
    </div>}
  </>
}

function ConnectionView({ data }: { data: Snapshot }) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  return <Tabs defaultValue="online" className="min-w-0">
    <div className="flex flex-wrap items-center gap-2">
      <TabsList aria-label={t('connections.title')} className="h-auto max-w-full flex-wrap">
        <TabsTrigger value="online" className="gap-1.5">
          {t('connections.current')}{data.online && <span className="tabular-nums">{subscriptionCount(data.online)}</span>}
        </TabsTrigger>
        <TabsTrigger value="history">{t('connections.history')}</TabsTrigger>
      </TabsList>
      <div className="min-w-0 flex-auto basis-full sm:max-w-sm sm:basis-64">
        <Input value={search} onChange={event => setSearch(event.target.value)} aria-label={t('connections.search')}
          placeholder={t('connections.search')} />
      </div>
      <span className="ms-auto flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className={cn('size-2 rounded-full', data.fresh ? 'bg-green-500' : 'bg-amber-500')} />
        {t(data.fresh ? 'connections.updated' : 'connections.stale')} {new Date(data.at * 1000).toLocaleTimeString()}
      </span>
    </div>
    <TabsContent value="online">
      <ConnectionList key={search} data={data} history={false} search={search} />
    </TabsContent>
    <TabsContent value="history">
      <ConnectionList key={search} data={data} history search={search} />
    </TabsContent>
  </Tabs>
}

export function Connections({ row }: { row: ServerAssignment }) {
  const { t } = useTranslation()
  const { state, retry } = useConnections(row)
  return <section className="min-w-0 space-y-3 rounded-xl border p-4 text-sm">
    {state.status === 'ready' ? <ConnectionView data={state} /> : <div className="flex items-center gap-3" role="status">
      {t('connections.' + state.status)}
      {state.status === 'lost' && <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>}
    </div>}
  </section>
}

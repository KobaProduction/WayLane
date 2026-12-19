import { useMemo, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { Button } from '@/shared/ui/button'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Card, CardContent } from '@/shared/ui/card'
import { Skeleton } from '@/shared/ui/skeleton'
import { $fetch } from '@/shared/api/http'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { filterByRegistration, registrationCounts, validRegistrationFilter } from '@/entities/node'
import { NODE_STATUS_REFRESH_MS } from '@/entities/node'
import type { NodeRegistration, NodeWssObservation, NodeWssSummary } from '@/entities/node'
import { NodeInventoryTable } from './node-inventory-table'

const registrationFilters = ['all', 'approved', 'pending', 'revoked'] as const
type RegistrationFilter = typeof registrationFilters[number]

function registrationFilterParams(params: URLSearchParams, status: RegistrationFilter) {
  const next = new URLSearchParams(params)
  if (status === 'all') next.delete('status')
  else next.set('status', status)
  return next
}

type NodeFiltersProps = {
  selected: RegistrationFilter
  counts: ReturnType<typeof registrationCounts>
  select: (status: RegistrationFilter) => void
}

function NodeRegistrationFilters({ selected, counts, select }: NodeFiltersProps) {
  const { t } = useTranslation()
  return <div role="group" className="flex min-w-0 flex-wrap gap-1" aria-label={t('nodes.registryOverview.stats')}>
    {registrationFilters.map(status => <Button key={status} type="button" size="sm"
      variant={selected === status ? 'secondary' : 'ghost'} aria-pressed={selected === status}
      onClick={() => select(status)}>
      {t('nodes.registryOverview.' + status)}
      <span className="tabular-nums text-muted-foreground">{counts[status]}</span>
    </Button>)}
  </div>
}

function EmptyNodeInventory({ description, showCreate }: { description: string; showCreate?: boolean }) {
  const { t } = useTranslation()
  return <Card>
    <CardContent className="space-y-3 p-6 text-center">
      <p role="status" className="text-sm text-muted-foreground">{description}</p>
      {showCreate && <Button type="button" size="sm" variant="outline"
        onClick={() => window.dispatchEvent(new Event('openNodeDialog'))}>{t('nodes.addNode')}</Button>}
    </CardContent>
  </Card>
}

function useInventoryState() {
  const [nodes, setNodes] = useState<NodeRegistration[]>([])
  const [observations, setObservations] = useState<NodeWssObservation[] | null>(null)
  const [checkedAt, setCheckedAt] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const generation = useRef(0)
  return { nodes, setNodes, observations, setObservations, checkedAt, setCheckedAt, error, setError, loading, setLoading, loaded, setLoaded, generation }
}

type InventoryState = ReturnType<typeof useInventoryState>

async function refreshWss(state: InventoryState, current: () => boolean) {
  try {
    const snapshot = await $fetch<NodeWssSummary>('/api/node-registry/analytics/summary')
    if (!current()) return
    state.setObservations(snapshot.nodes)
    state.setCheckedAt(Date.now())
  } catch { /* Registration data remains valid even when WSS analytics is unavailable. */ }
}

function updateRegistrations(state: InventoryState, nodes: NodeRegistration[]) {
  state.setNodes(nodes)
  state.setError('')
  state.setObservations(null)
  state.setCheckedAt(null)
}

function finishInventoryLoad(state: InventoryState, current: () => boolean) {
  if (!current()) return
  state.setLoaded(true)
  state.setLoading(false)
}

function loadInventory(canRead: boolean, canReadStats: boolean, state: InventoryState) {
  return async () => {
    if (!canRead) return
    const id = ++state.generation.current
    const current = () => id === state.generation.current
    state.setLoading(true)
    try {
      const result = await $fetch<{ nodes: NodeRegistration[] }>('/api/node-registry/nodes')
      if (!current()) return
      updateRegistrations(state, result.nodes)
      if (canReadStats) await refreshWss(state, current)
    } catch {
      if (current()) state.setError('nodes.details.loadFailed')
    } finally {
      finishInventoryLoad(state, current)
    }
  }
}

function useRegistrationOverview(canRead: boolean, canReadStats: boolean) {
  const state = useInventoryState()
  const { generation } = state
  const refresh = useMemo(() => loadInventory(canRead, canReadStats, state), [canRead, canReadStats])

  useEffect(() => {
    void refresh()
    const onRegistered = () => { void refresh() }
    window.addEventListener('waylane:nodes-refresh', onRegistered)
    const interval = window.setInterval(() => {
      if (canReadStats && document.visibilityState === 'visible') void refresh()
    }, NODE_STATUS_REFRESH_MS)
    return () => {
      generation.current++
      window.clearInterval(interval)
      window.removeEventListener('waylane:nodes-refresh', onRegistered)
    }
  }, [canReadStats, generation, refresh])
  return { ...state, refresh }
}

/** Registration list is a read-only overview; all management actions live in the Node detail route. */
export default function NodeRegistryList() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const canRead = hasPermission(admin, 'nodes', 'read')
  const canCreate = hasPermission(admin, 'nodes', 'create')
  const canReadStats = hasPermission(admin, 'nodes', 'stats')
  const [params, setParams] = useSearchParams()
  const filter = validRegistrationFilter(params.get('status'))
  const { nodes, observations, checkedAt, error, loading, loaded, refresh } = useRegistrationOverview(canRead, canReadStats)

  if (!canRead) return <Alert variant="destructive" className="m-4 w-auto sm:mx-6">
    <AlertDescription>{t('nodes.details.noAccess')}</AlertDescription>
  </Alert>

  const counts = registrationCounts(nodes)
  const visible = filterByRegistration(nodes, filter)
  const checkedLabel = checkedAt !== null ? new Date(checkedAt).toLocaleTimeString() : null
  return (
    <section className="min-w-0 space-y-3 px-4 py-3 sm:px-6 sm:py-4" aria-label={t('nodes.registryOverview.title')}>
      <div className="flex flex-wrap items-center gap-2 border-b pb-3">
        <NodeRegistrationFilters selected={filter} counts={counts}
          select={status => setParams(registrationFilterParams(params, status), { replace: true })} />
        <Button type="button" variant="outline" size="sm" className="ms-auto" onClick={() => void refresh()} disabled={loading}>
          {t('nodes.workspace.refresh')}
        </Button>
      </div>
      {error && <Alert variant="destructive"><AlertDescription>{t(error)}</AlertDescription></Alert>}
      {!loaded && !error && <div role="status" className="space-y-2">
        <span className="sr-only">{t('nodes.details.loading')}</span>
        <Skeleton aria-hidden="true" className="h-28 w-full" />
      </div>}
      {loaded && !error && nodes.length === 0 &&
        <EmptyNodeInventory description={t('nodes.emptyHint')} showCreate={canCreate} />}
      {loaded && !error && nodes.length > 0 && visible.length === 0 &&
        <EmptyNodeInventory description={t('nodes.registryOverview.noMatches')} />}
      {visible.length > 0 && <div className="space-y-2">
        {checkedLabel && <p className="text-xs text-muted-foreground">{t('nodes.workspace.checkedAt')}: {checkedLabel}</p>}
        <NodeInventoryTable nodes={visible} {...{ filter, checkedAt, observations }} />
      </div>}
    </section>
  )
}

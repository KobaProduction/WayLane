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
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { InventoryFilters } from './inventory-filters'
import { selectedAssignments, filterByRegistration, useServerAssignments, validRegistrationFilter } from '@/entities/node'
import { NODE_STATUS_REFRESH_MS } from '@/entities/node'
import { matchesServer } from '../model/server-search'
import type { NodeRegistration, NodeTelemetrySummary } from '@/entities/node'
import { NodeInventoryTable } from './node-inventory-table'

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
  const [observations, setObservations] = useState<NodeTelemetrySummary['nodes'] | null>(null)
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
    const snapshot = await $fetch<NodeTelemetrySummary>('/api/node-registry/analytics/summary')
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

export default function NodeRegistryList() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const canRead = hasPermission(admin, 'nodes', 'read')
  const canCreate = hasPermission(admin, 'nodes', 'create')
  const canReadStats = hasPermission(admin, 'nodes', 'stats')
  const showProfiles = hasPermission(admin, 'cores', 'read')
  const assignments = useServerAssignments(canRead && showProfiles)
  const [params] = useSearchParams()
  const [mode, setMode] = usePersistedViewMode('view-mode:nodes')
  const editable = hasPermission(admin, 'nodes', 'update_core')
  const filter = validRegistrationFilter(params.get('status'))
  const { nodes, observations, checkedAt, error, loading, loaded, refresh } = useRegistrationOverview(canRead, canReadStats)

  if (!canRead) return <Alert variant="destructive" className="m-4 w-auto sm:mx-6">
    <AlertDescription>{t('nodes.details.noAccess')}</AlertDescription>
  </Alert>

  const query = params.get('q') ?? ''
  const engine = params.get('engine')
  const visible = filterByRegistration(nodes, filter).filter(node => {
    const rows = assignments.data?.get(node.node_uuid)
    if (showProfiles && engine && !selectedAssignments(rows ?? []).some(row => row.engine === engine)) return false
    return matchesServer(node, query, rows)
  })
  const filtered = !!query || !!engine || filter !== 'all'
  return (
    <section className="flex w-full min-w-0 flex-col items-start gap-2 px-4" aria-label={t('nodes.registryOverview.title')}>
      <div className="w-full flex-1 space-y-4 py-4">
        <InventoryFilters {...{ mode, setMode, filter, showProfiles }} refreshing={loading || assignments.isFetching}
          refresh={() => {
            void refresh()
            if (showProfiles) void assignments.refetch()
          }} />
        <div className="min-h-[55dvh]">
          {error && <Alert variant="destructive"><AlertDescription>{t(error)}</AlertDescription></Alert>}
          {!loaded && !error && <div role="status" className="space-y-2">
            <span className="sr-only">{t('nodes.details.loading')}</span>
            <Skeleton aria-hidden="true" className="h-28 w-full" />
          </div>}
          {loaded && !error && nodes.length === 0 &&
            <EmptyNodeInventory description={t('nodes.emptyHint')} showCreate={canCreate} />}
          {loaded && !error && nodes.length > 0 && visible.length === 0 &&
            <EmptyNodeInventory description={t('nodes.registryOverview.noMatches')} />}
          {visible.length > 0 && <NodeInventoryTable key={params.toString()} nodes={visible} profiles={assignments.data}
            {...{ filter, checkedAt, observations, mode, editable, filtered }} />}
        </div>
      </div>
    </section>
  )
}

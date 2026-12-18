import { useMemo, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { $fetch } from '@/shared/api/http'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { filterByRegistration, registrationCounts, validRegistrationFilter } from '@/entities/node'
import { NODE_STATUS_REFRESH_MS, observedWssPresence } from '@/entities/node'
import type { NodeRegistration, NodeWssObservation, NodeWssSummary } from '@/entities/node'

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

function inventoryLoadFailure(reason: unknown) {
  return reason instanceof Error ? reason.message : 'Не удалось получить реестр Node'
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
    } catch (reason) {
      if (current()) state.setError(inventoryLoadFailure(reason))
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


  if (!canRead) return <p className="p-4 text-sm text-muted-foreground" role="alert">{t('nodes.details.noAccess', { defaultValue: 'Недостаточно прав для просмотра Node.' })}</p>

  const counts = registrationCounts(nodes)
  const visible = filterByRegistration(nodes, filter)
  const checkedLabel = checkedAt !== null ? new Date(checkedAt).toLocaleTimeString() : null
  return (
    <section className="min-w-0 space-y-3 px-4 py-3" aria-label={t('nodes.registryOverview.title', { defaultValue: 'Реестр узлов' })}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1" aria-label={t('nodes.registryOverview.stats')}>
          {(['all', 'approved', 'pending', 'revoked'] as const).map(status => (
            <Button key={status} type="button" size="sm" variant={filter === status ? 'secondary' : 'ghost'} aria-pressed={filter === status}
              onClick={() => {
                const next = new URLSearchParams(params)
                if (status === 'all') next.delete('status')
                else next.set('status', status)
                setParams(next, { replace: true })
              }}>
              {t('nodes.registryOverview.' + status)} <span className="ml-1 tabular-nums text-muted-foreground">{counts[status]}</span>
            </Button>
          ))}
        </div>
        <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => void refresh()} disabled={loading}>
          {t('nodes.workspace.refresh')}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!loaded && !error && <p role="status" className="text-sm text-muted-foreground">{t('nodes.details.loading', { defaultValue: 'Загрузка данных Node…' })}</p>}
      {loaded && !error && nodes.length === 0 && <div className="space-y-3 rounded-lg border border-dashed p-8 text-center">
        <p className="text-sm text-muted-foreground">{t('nodes.emptyHint')}</p>
        {canCreate && <Button variant="outline" onClick={() => window.dispatchEvent(new Event('openNodeDialog'))}>{t('nodes.addNode')}</Button>}
      </div>}
      {loaded && !error && nodes.length > 0 && visible.length === 0 && (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground" role="status">
          {t('nodes.registryOverview.noMatches', { defaultValue: 'Узлов с таким статусом нет.' })}
        </p>
      )}
      {visible.length > 0 && <div className="space-y-2">
        {checkedLabel && <p className="text-xs text-muted-foreground">{t('nodes.workspace.checkedAt')}: {checkedLabel}</p>}
        <div className="min-w-0 rounded-lg border">
          <Table className="min-w-[590px]">
            <TableHeader><TableRow>
              <TableHead>{t('nodes.details.title')}</TableHead>
              <TableHead>{t('nodes.workspace.connectionLabel')}</TableHead>
              <TableHead>{t('nodes.publicAddress')}</TableHead>
              <TableHead>{t('nodes.workspace.registration')}</TableHead>
              <TableHead className="text-end">{t('nodes.workspace.action')}</TableHead>
            </TableRow></TableHeader>
            <TableBody>{visible.map(node => {
              const wss = observedWssPresence(node.node_uuid, checkedAt, observations)
              const target = '/nodes/registry/' + encodeURIComponent(node.node_uuid) + (filter === 'all' ? '' : '?returnStatus=' + filter)
              return <TableRow key={node.node_uuid}>
                <TableCell className="font-medium"><Link className="text-primary hover:underline" to={target}>{node.display_name}</Link></TableCell>
                <TableCell><Badge variant={wss === 'recent' ? 'green' : 'outline'}>{t('nodes.workspace.connection.' + wss)}</Badge></TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{node.reported_ipv4 ?? node.reported_ipv6 ?? '—'}</TableCell>
                <TableCell>{t('nodes.nodeStatus.' + node.status)}</TableCell>
                <TableCell className="text-end"><Link className="text-primary font-medium hover:underline" to={target}>{t('nodes.details.open')}</Link></TableCell>
              </TableRow>
            })}</TableBody>
          </Table>
        </div>
      </div>}

    </section>
  )
}

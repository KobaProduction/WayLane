import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import type { NodeRegistration } from '../model/node-registry-types'

import { NODE_CORES, nodeSupportsCore, type StandaloneCoreId as CoreId } from '../model/standalone-cores'

export type CoreObservation = {
  configured: boolean
  generation?: number
  applied_generation?: number | null
  status?: string
  runtime_status?: string
  reported_at?: string | null
}
type Result = { state: 'ready'; value: CoreObservation } | { state: 'error' }

function reportedExactGeneration(value: CoreObservation): boolean {
  return typeof value.generation === 'number' && value.generation > 0 && value.generation === value.applied_generation
    && typeof value.reported_at === 'string' && Number.isFinite(Date.parse(value.reported_at))
}

export function coreObservationStatus(supported: boolean, result?: Result) {
  if (!supported) return 'unsupported'
  if (!result) return 'loading'
  if (result.state === 'error') return 'unavailable'
  const value = result.value
  if (value.configured === false) return 'notConfigured'
  if (value.configured !== true) return 'unknown'
  const status = value.status ?? value.runtime_status
  if (status === 'running') return reportedExactGeneration(value) ? 'reportedRunning' : 'pending'
  if (status === 'stopped') return reportedExactGeneration(value) ? 'stopped' : 'unknown'
  if (status === 'requires_restart') return 'requiresRestart'
  if (status === 'pending') return 'pending'
  if (status === 'error') return 'error'
  return 'unknown'
}

const observationBadge: Partial<Record<ReturnType<typeof coreObservationStatus>, 'green' | 'red' | 'yellow'>> = {
  reportedRunning: 'green', error: 'red', pending: 'yellow',
}

/** Capability means driver support, not that a Core is running. */
export function NodeCoreInventory({ node, returnStatus, canManage }: { node: NodeRegistration; returnStatus: string; canManage: boolean }) {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.workspace.' + key)
  const [results, setResults] = useState<Partial<Record<CoreId, Result>>>({})
  const [loading, setLoading] = useState(false)
  const requestId = useRef(0)
  const reload = useCallback(async () => {
    const id = ++requestId.current
    setLoading(true)
    const entries = await Promise.all(NODE_CORES.filter(core => nodeSupportsCore(node, core.id)).map(async core => {
      try {
        const value = await $fetch<CoreObservation>('/api/node-registry/nodes/' + encodeURIComponent(node.node_uuid) + '/' + core.id, { retry: 0 })
        return [core.id, { state: 'ready', value }] as const
      } catch {
        return [core.id, { state: 'error' }] as const
      }
    }))
    if (id !== requestId.current) return
    setResults(Object.fromEntries(entries))
    setLoading(false)
  }, [node])
  useEffect(() => {
    setResults({})
    void reload()
    return () => { requestId.current++ }
  }, [reload])
  const suffix = returnStatus === 'all' ? '' : '&returnStatus=' + encodeURIComponent(returnStatus)
  return <section className="space-y-3" aria-label={tr('cores')}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold">{tr('cores')}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{tr('coresHint')}</p>
      </div>
      <Button variant="outline" size="sm" onClick={() => void reload()} disabled={loading}>{tr('refresh')}</Button>
    </div>
    <div className="min-w-0 rounded-lg border">
      <Table className="min-w-[590px]">
        <TableHeader><TableRow><TableHead>{tr('core')}</TableHead><TableHead>{tr('protocols')}</TableHead><TableHead>{tr('state')}</TableHead><TableHead>{tr('reportedAt')}</TableHead><TableHead className="text-end">{tr('action')}</TableHead></TableRow></TableHeader>
        <TableBody>{NODE_CORES.map(core => {
          const supported = nodeSupportsCore(node, core.id)
          const result = results[core.id]
          const value = result?.state === 'ready' ? result.value : undefined
          const status = coreObservationStatus(supported, result)
          return <TableRow key={core.id}>
            <TableCell className="py-1.5 font-medium">{core.name}</TableCell>
            <TableCell className="py-1.5 text-muted-foreground">{core.protocols}</TableCell>
            <TableCell className="py-1.5"><Badge variant={observationBadge[status] ?? 'outline'}>{tr(status)}</Badge></TableCell>
            <TableCell className="whitespace-nowrap py-1.5 text-xs tabular-nums text-muted-foreground">{value?.reported_at ? new Date(value.reported_at).toLocaleString() : '—'}</TableCell>
            <TableCell className="py-1.5 text-end">{supported && canManage && status === 'reportedRunning' ?
              <Link to={'?tab=' + core.id + suffix} className="text-sm font-medium text-primary underline-offset-4 hover:underline">{tr('manage')}</Link> : '—'}</TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div>
  </section>
}

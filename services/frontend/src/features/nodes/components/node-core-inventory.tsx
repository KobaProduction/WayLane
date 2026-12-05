import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { $fetch } from '@/service/http'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { NodeRegistration } from './node-registry-types'

export const NODE_CORES = [
  { id: 'xray', name: 'Xray', capability: 'xray.protobuf.binary', protocols: 'VLESS, VMess, Trojan…' },
  { id: 'blazecore', name: 'BlazeCore', capability: 'blazecore.private-socks.v1', protocols: 'VLESS, VMess, Trojan · TLS' },
  { id: 'awg', name: 'AmneziaWG / WireGuard', capability: 'awg.protobuf.binary', protocols: 'WireGuard · UDP' },
] as const
type CoreId = typeof NODE_CORES[number]['id']
export type CoreObservation = {
  configured: boolean
  generation?: number
  applied_generation?: number | null
  status?: string
  runtime_status?: string
  reported_at?: string | null
}
type Result = { state: 'ready'; value: CoreObservation } | { state: 'error' }

export function coreObservationStatus(supported: boolean, result?: Result) {
  if (!result) return 'loading'
  if (result.state === 'error') return 'unavailable'
  const value = result.value
  if (!value.configured) return supported ? 'notConfigured' : 'unsupported'
  const status = value.status ?? value.runtime_status
  if (status === 'running') return value.generation !== undefined && value.generation === value.applied_generation ? 'reportedRunning' : 'pending'
  if (status === 'stopped') return 'stopped'
  if (status === 'pending') return 'pending'
  if (status === 'error') return 'error'
  return 'unknown'
}

/** Capability means driver support, not that a Core is running. */
export function NodeCoreInventory({ node, returnStatus }: { node: NodeRegistration; returnStatus: string }) {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.workspace.' + key)
  const [results, setResults] = useState<Partial<Record<CoreId, Result>>>({})
  const [loading, setLoading] = useState(false)
  const requestId = useRef(0)
  const reload = useCallback(async () => {
    const id = ++requestId.current
    setLoading(true)
    const entries = await Promise.all(NODE_CORES.map(async core => {
      try {
        const value = await $fetch<CoreObservation>('/api/node-registry/nodes/' + encodeURIComponent(node.node_uuid) + '/' + core.id)
        return [core.id, { state: 'ready', value }] as const
      } catch {
        return [core.id, { state: 'error' }] as const
      }
    }))
    if (id !== requestId.current) return
    setResults(Object.fromEntries(entries))
    setLoading(false)
  }, [node.node_uuid])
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
          const supported = node.capabilities.includes(core.capability)
          const result = results[core.id]
          const value = result?.state === 'ready' ? result.value : undefined
          const status = coreObservationStatus(supported, result)
          return <TableRow key={core.id}>
            <TableCell className="py-1.5 font-medium">{core.name}</TableCell>
            <TableCell className="py-1.5 text-muted-foreground">{core.protocols}</TableCell>
            <TableCell className="py-1.5"><Badge variant={status === 'reportedRunning' ? 'green' : status === 'error' ? 'red' : status === 'pending' ? 'yellow' : 'outline'}>{tr(status)}</Badge></TableCell>
            <TableCell className="whitespace-nowrap py-1.5 text-xs tabular-nums text-muted-foreground">{value?.reported_at ? new Date(value.reported_at).toLocaleString() : '—'}</TableCell>
            <TableCell className="py-1.5 text-end">{core.id === 'awg' ?
              <Link to="/nodes/wireguard" className="text-sm font-medium text-primary underline-offset-4 hover:underline">{tr('wireguardSettings')}</Link> :
              <Link to={'?tab=' + core.id + suffix} className="text-sm font-medium text-primary underline-offset-4 hover:underline">{tr('manage')}</Link>}</TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div>
  </section>
}

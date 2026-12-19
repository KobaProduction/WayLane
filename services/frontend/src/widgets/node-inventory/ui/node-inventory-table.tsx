import type { MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { observedWssPresence, type NodeRegistration, type NodeWssObservation, type validRegistrationFilter } from '@/entities/node'
import { Badge } from '@/shared/ui/badge'
import { Card } from '@/shared/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'

type Filter = ReturnType<typeof validRegistrationFilter>
type Props = { nodes: NodeRegistration[]; filter: Filter; checkedAt: number | null; observations: NodeWssObservation[] | null }

function detailPath(uuid: string, filter: Filter) {
  const path = '/nodes/registry/' + encodeURIComponent(uuid)
  return filter === 'all' ? path : path + '?returnStatus=' + encodeURIComponent(filter)
}

export function canOpenNodeFromRow(event: MouseEvent<HTMLTableRowElement>): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
  if (!(event.target instanceof Element) || event.target.closest('a, button, input, select, textarea, [role="button"]')) return false
  return window.getSelection()?.isCollapsed !== false
}

function NodeInventoryRow({ node, filter, checkedAt, observations }: Omit<Props, 'nodes'> & { node: NodeRegistration }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const wss = observedWssPresence(node.node_uuid, checkedAt, observations)
  const target = detailPath(node.node_uuid, filter)
  return <TableRow className="cursor-pointer" onClick={event => { if (canOpenNodeFromRow(event)) navigate(target) }}>
    <TableCell className="font-medium"><Link className="text-primary underline-offset-4 hover:underline" to={target}>{node.display_name}</Link></TableCell>
    <TableCell><Badge variant={wss === 'recent' ? 'green' : 'outline'}>{t('nodes.workspace.connection.' + wss)}</Badge></TableCell>
    <TableCell className="whitespace-nowrap tabular-nums">{node.reported_ipv4 ?? node.reported_ipv6 ?? '—'}</TableCell>
    <TableCell><Badge variant="outline">{t('nodes.nodeStatus.' + node.status)}</Badge></TableCell>
  </TableRow>
}

export function NodeInventoryTable({ nodes, ...scope }: Props) {
  const { t } = useTranslation()
  return <Card className="min-w-0 overflow-hidden">
    <Table className="min-w-[420px]">
      <TableHeader><TableRow>
        <TableHead>{t('nodes.details.title')}</TableHead>
        <TableHead>{t('nodes.workspace.connectionLabel')}</TableHead>
        <TableHead>{t('nodes.publicAddress')}</TableHead>
        <TableHead>{t('nodes.workspace.registration')}</TableHead>
      </TableRow></TableHeader>
      <TableBody>{nodes.map(node => <NodeInventoryRow key={node.node_uuid} node={node} {...scope} />)}</TableBody>
    </Table>
  </Card>
}

import { assignmentKey, runtimeKeys } from '@/entities/node'
import { NodeCoreLogs, NodeEvents } from './node-journals'
import { RuntimeActions } from '@/features/manage-server-runtime'
import { useServerAssignments, confirmedRunning, confirmedDisabled, selectedAssignments, validRegistrationFilter, type ServerAssignment, type NodeRegistration, validNodeDetailTab } from '@/entities/node'
import { ServerCoreForm } from './server-core-form'
import { useIsMutating, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { useAdmin } from '@/entities/administrator'
import { Button } from '@/shared/ui/button'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Card, CardContent } from '@/shared/ui/card'
import { Skeleton } from '@/shared/ui/skeleton'
import { useNodeRegistration } from '../model/use-node-registration'
import {
  nodeRegistryAccess, useNodeDecision, useNodeRenaming,
  useUnresolvedNodeAssignments,
  type NodeRegistrationActions, type NodeRegistryAccess,
  type RegistryPanelTab, type UnresolvedNodeAssignments,
} from './node-registry-panel-state'
import {
  NodeRegistryHeader, NodeRegistryOverview,
  RevokeNodeRegistration, type RegistryTranslate,
} from './node-registry-panel-overview'

type RegistryEntryContext = {
  slots: ServerAssignment[]
  active?: ServerAssignment
  pending: boolean
  access: NodeRegistryAccess
  detailTab: RegistryPanelTab
  t: RegistryTranslate
  decisions: NodeRegistrationActions
  receipts: UnresolvedNodeAssignments
}

type RegistryEntryProps = RegistryEntryContext & { node: NodeRegistration }

function OverviewActions({ node, active, access, decisions, receipts, t }: RegistryEntryProps) {
  const approved = node.status === 'approved'
  const busy = useIsMutating({ mutationKey: runtimeKeys.change(node.node_uuid) }) > 0
  const power = useIsMutating({ mutationKey: runtimeKeys.power(node.node_uuid) }) > 0
  if (busy || active?.switch) return null
  return <>
    {approved && active && !confirmedDisabled(active) && <RuntimeActions node={node} row={active} blocked={!!receipts.unresolvedProfiles[node.node_uuid]} />}
    {access.canApprove && node.status === 'pending' && <Button size="sm" disabled={decisions.loading}
      onClick={() => void decisions.decide(node.node_uuid, 'approve')}>{t('nodes.details.approve')}</Button>}
    {access.canApprove && node.status !== 'revoked' && <RevokeNodeRegistration node={node} actions={{ ...decisions, loading: decisions.loading || power }} t={t} />}
  </>
}

function NodeRegistryEntry(props: RegistryEntryProps) {
  const { node, access, detailTab, t, receipts } = props
  const approved = node.status === 'approved'
  const power = useIsMutating({ mutationKey: runtimeKeys.power(node.node_uuid) }) > 0
  const noAccess = <p role="alert">{t('nodes.controlJournal.noAccess')}</p>
  if (detailTab === 'events') return access.canReadEvents ? <NodeEvents uuid={node.node_uuid} /> : noAccess
  if (detailTab === 'core-logs') return approved && access.canReadCoreLogs
    ? <NodeCoreLogs rows={props.slots} pending={props.pending} /> : noAccess
  const off = approved && access.canReadCores && props.slots.length === 1 && confirmedDisabled(props.slots[0])
  const actions = <OverviewActions {...props} />
  return <NodeRegistryOverview node={node} t={t} actions={!off && actions}>
    {approved && access.canReadCores && <ServerCoreForm node={node} receipts={receipts}
      canManage={access.canManageCore && !power} extraActions={off ? actions : undefined} />}
  </NodeRegistryOverview>
}

/** Node details and capability-scoped Core controls. */
export default function NodeRegistryPanel({ detailNodeUuid }: { detailNodeUuid: string }) {
  const { admin } = useAdmin()
  const [searchParams] = useSearchParams()
  const detailTab = validNodeDetailTab(searchParams.get('tab'))
  const returnStatus = validRegistrationFilter(searchParams.get('returnStatus'))
  const { t } = useTranslation()
  const access = nodeRegistryAccess(admin)
  const { canRead, canReadWss, canApprove } = access
  const { node: currentNode, status, observations, wssCheckedAt, refresh } = useNodeRegistration(detailNodeUuid, canRead, canReadWss)
  const receipts = useUnresolvedNodeAssignments()
  const renaming = useNodeRenaming(canApprove, refresh)
  const decisions = useNodeDecision(canApprove, refresh)
  const client = useQueryClient()
  const returnUrl = returnStatus === 'all' ? '/nodes' : '/nodes?status=' + returnStatus

  const assignments = useServerAssignments(canRead && access.canReadCores, canReadWss ? 'presence' : 'dedicated')
  const slots = selectedAssignments(assignments.data?.get(detailNodeUuid) ?? [])
  const changing = useIsMutating({ mutationKey: ['change-core', detailNodeUuid] }) > 0
  const active = !changing && slots.length === 1 && (confirmedRunning(slots[0]) || confirmedDisabled(slots[0])) ? slots[0] : undefined
  async function refreshOverview() {
    await Promise.all([refresh(), client.invalidateQueries({ queryKey: assignmentKey }),
      client.invalidateQueries({ queryKey: ['install-images', detailNodeUuid] }),
      client.invalidateQueries({ queryKey: ['configuration-options'] })])
  }

  if (!canRead) return <Alert variant="destructive" className="m-4 w-auto sm:mx-6">
    <AlertDescription>{t('nodes.details.noAccess')}</AlertDescription>
  </Alert>

  const context = { active, slots, pending: assignments.isPending, access, detailTab, t, decisions, receipts }
  return (
    <div className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
      <NodeRegistryHeader {...{ active, currentNode, returnUrl, t, detailTab, returnStatus, observations, wssCheckedAt }} refresh={refreshOverview} loading={decisions.loading}
        renaming={canApprove ? renaming : undefined} canReadEvents={access.canReadEvents} canReadCoreLogs={access.canReadCoreLogs && currentNode?.status === 'approved'} />
      <div className="space-y-4">
        {status === 'failed' && <Alert variant="destructive"><AlertDescription>{t('nodes.details.loadFailed')}</AlertDescription></Alert>}
        {status === 'loading' && <div role="status">
          <span className="sr-only">{t('nodes.details.loading')}</span>
          <Skeleton aria-hidden="true" className="h-28 w-full" />
        </div>}
        {status === 'missing' && <Card><CardContent className="p-6 text-sm text-muted-foreground">
          {t('nodes.details.notFound')}
        </CardContent></Card>}
        {currentNode && <NodeRegistryEntry key={currentNode.node_uuid} node={currentNode} {...context} />}
      </div>
    </div>
  )
}

import { validRegistrationFilter, type NodeRegistration, type NodeWssObservation, NodeCoreInventory, validNodeDetailTab } from '@/entities/node'
import { NodeCoreVersions } from './node-core-versions'
import { NodeBlazeCorePanel } from './node-blazecore-panel'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { useAdmin, hasPermission, hasScopeAll } from '@/entities/administrator'
import { NodeSubscriptionSync } from '@/features/manage-node-subscription-sync'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { useNodeLifecycle } from '../model/use-node-lifecycle'
import { useNodeXrayRuntime } from '../model/use-node-xray-runtime'
import {
  isRegistryOperationTab, isRegistryXrayTab, nodeRegistryAccess, useNodeDecision, useNodeRenaming, useOpenedRegistrySection,
  useRefreshRegistryListing, useRegistryListing, useUnresolvedNodeAssignments,
  type NodeRegistrationActions, type NodeRegistryAccess, type NodeRenaming, type RegistryAdmin, type RegistryLifecycle,
  type RegistryPanelTab, type RegistryReturnStatus, type RegistryXray, type UnresolvedNodeAssignments,
} from './node-registry-panel-state'
import {
  NodeRegistryDiagnostics, NodeRegistryHeader, NodeRegistryOverview, NodeRegistryStatusNotes, NodeRegistrySubNavigation,
  RevokeNodeRegistration, type RegistryTranslate,
} from './node-registry-panel-overview'
import { NodeRegistryConfirmations, NodeRegistryOperations } from './node-registry-panel-operations'
import { NodeRegistryXraySection } from './node-registry-panel-xray'

type RegistryEntryContext = {
  admin: RegistryAdmin
  access: NodeRegistryAccess
  detailTab: RegistryPanelTab
  returnStatus: RegistryReturnStatus
  t: RegistryTranslate
  lifecycle: RegistryLifecycle
  xray: RegistryXray
  renaming: NodeRenaming
  decisions: NodeRegistrationActions
  receipts: UnresolvedNodeAssignments
  observations: NodeWssObservation[] | null
  wssCheckedAt: number | null
}

type RegistryEntryProps = RegistryEntryContext & { node: NodeRegistration }

function RegistryBlazeSection({ node, admin, access, receipts }: Pick<RegistryEntryProps, 'node' | 'admin' | 'access' | 'receipts'>) {
  return (
    <NodeBlazeCorePanel
      node={node}
      canManage={access.canManageXray}
      canReadGroups={hasPermission(admin, 'groups', 'read')}
      canReadPresets={hasPermission(admin, 'cores', 'read')}
      canBindTLS={access.canBindTLS}
      canReadSettings={hasPermission(admin, 'settings', 'read')}
      unresolved={receipts.unresolvedProfiles[node.node_uuid]}
      onUnresolved={next => receipts.setUnresolved(node.node_uuid, next)}
    />
  )
}

function NodeRegistryEntry(props: RegistryEntryProps) {
  const { node, admin, access, detailTab, returnStatus, t, lifecycle, xray, renaming, decisions, receipts, observations, wssCheckedAt } = props
  const { canRead, canApprove, canReconnect, canManageXray, canBindTLS, canReadEvents } = access
  const approved = node.status === 'approved'
  const overview = detailTab === 'overview'
  return (
    <div className="min-w-0 space-y-4">
      <div className="min-w-0 space-y-3">
        {overview && <NodeRegistryOverview {...{ node, canApprove, t, renaming, observations, wssCheckedAt }} />}
        {(overview || detailTab === 'cores') && approved && <NodeCoreInventory key={node.node_uuid} node={node} returnStatus={returnStatus} />}
        <NodeRegistrySubNavigation {...{ detailTab, returnStatus, t }} />
        <NodeRegistryStatusNotes {...{ detailTab, node, t, canApprove, canReconnect, canManageXray }} />
        {isRegistryOperationTab(detailTab) && approved && (canApprove || (detailTab === 'operations' && canReconnect)) && <NodeRegistryOperations {...{ node, detailTab, canApprove, canReconnect, lifecycle, t }} />}
        {detailTab === 'diagnostics' && <NodeRegistryDiagnostics {...{ node, canReadEvents, t, observations, wssCheckedAt }} />}
      </div>
      {detailTab === 'operations' && approved && canManageXray && hasScopeAll(admin, 'subscriptions', 'read') &&
        <NodeSubscriptionSync key={node.node_uuid} nodeUuid={node.node_uuid} nodeName={node.display_name} t={t} />}
      {isRegistryXrayTab(detailTab) && canManageXray && approved && <NodeRegistryXraySection {...{ node, detailTab, canBindTLS, xray }} />}
      {detailTab === 'core-versions' && approved && canRead && <NodeCoreVersions node={node}
        canManage={canManageXray && hasPermission(admin, 'cores', 'read')} unresolved={receipts.unresolvedProfiles[node.node_uuid]} />}
      {detailTab === 'blazecore' && approved && canRead && <RegistryBlazeSection {...{ node, admin, access, receipts }} />}
      {overview && canApprove && node.status === 'pending' && (
        <Button size="sm" disabled={decisions.loading} onClick={() => void decisions.decide(node.node_uuid, 'approve')}>Подтвердить</Button>
      )}
      {detailTab === 'operations' && canApprove && node.status !== 'revoked' && <RevokeNodeRegistration node={node} actions={decisions} />}
    </div>
  )
}

/** Autonomous WayLane Node registration and supported core controls. */
export default function NodeDiscoveryPanel({ detailNodeUuid }: { detailNodeUuid: string }) {
  const { admin } = useAdmin()
  const [searchParams] = useSearchParams()
  const detailTab = validNodeDetailTab(searchParams.get('tab'))
  const returnStatus = validRegistrationFilter(searchParams.get('returnStatus'))
  const { t } = useTranslation()
  const access = nodeRegistryAccess(admin)
  const { canRead, canReadWss, canApprove, canReconnect, canManageXray } = access
  const { entries, initialLoaded, error, observations, wssCheckedAt, refresh } = useRegistryListing(canReadWss)
  const receipts = useUnresolvedNodeAssignments()
  const renaming = useNodeRenaming(canApprove, refresh)
  const decisions = useNodeDecision(canApprove, refresh)
  const currentNode = entries.find(node => node.node_uuid === detailNodeUuid)
  const operationNode = canRead && detailTab === 'operations' ? currentNode : undefined
  const lifecycle = useNodeLifecycle(canApprove, canReconnect, operationNode)
  const xray = useNodeXrayRuntime(canManageXray)
  const returnUrl = returnStatus === 'all' ? '/nodes' : '/nodes?status=' + returnStatus

  useRefreshRegistryListing(canRead, canReadWss, refresh)
  useOpenedRegistrySection({ detailNodeUuid, detailTab, currentNode, canManageXray, lifecycle, xray })

  if (!canRead) return <p role="alert" className="px-4 py-6 text-sm text-muted-foreground">{t('nodes.details.noAccess', { defaultValue: 'Недостаточно прав для просмотра Node.' })}</p>

  const context = { admin, access, detailTab, returnStatus, t, lifecycle, xray, renaming, decisions, receipts, observations, wssCheckedAt }
  return (
    <Card className="mx-4 my-3 min-w-0 border-0 shadow-none sm:mx-6 sm:my-4">
      <NodeRegistryHeader {...{ currentNode, returnUrl, t, detailTab, returnStatus, refresh }} loading={decisions.loading} />
      <CardContent className="space-y-4 px-0">
        {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
        {!initialLoaded && !error && <p role="status" className="text-sm text-muted-foreground">{t('nodes.details.loading', { defaultValue: 'Загрузка данных Node…' })}</p>}
        {initialLoaded && !currentNode && !error && <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          {t('nodes.details.notFound', { defaultValue: 'Node не найдена в реестре.' })}
          <Link to={returnUrl} className="ml-2 text-primary underline">{t('nodes.details.back', { defaultValue: 'К списку узлов' })}</Link>
        </div>}
        <div className="space-y-3">
          {entries.filter(node => node.node_uuid === detailNodeUuid).map(node => <NodeRegistryEntry key={node.node_uuid} node={node} {...context} />)}
        </div>
      </CardContent>
      <NodeRegistryConfirmations lifecycle={lifecycle} t={t} />
    </Card>
  )
}

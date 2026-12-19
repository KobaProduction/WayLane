import { validRegistrationFilter, type NodeRegistration, type NodeWssObservation, NodeCoreInventory, nodeSupportsCore, validNodeDetailTab } from '@/entities/node'
import { NodeCoreVersions } from './node-core-versions'
import { NodeBlazeCorePanel } from './node-blazecore-panel'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { useAdmin, hasPermission, hasScopeAll } from '@/entities/administrator'
import { NodeSubscriptionSync } from '@/features/manage-node-subscription-sync'
import { Button } from '@/shared/ui/button'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Card, CardContent } from '@/shared/ui/card'
import { Skeleton } from '@/shared/ui/skeleton'
import { useNodeRegistration } from '../model/use-node-registration'
import { useNodeXrayRuntime } from '../model/use-node-xray-runtime'
import {
  isRegistryXrayTab, nodeRegistryAccess, useNodeDecision, useNodeRenaming, useOpenedRegistrySection,
  useUnresolvedNodeAssignments,
  type NodeRegistrationActions, type NodeRegistryAccess, type NodeRenaming, type RegistryAdmin,
  type RegistryPanelTab, type RegistryReturnStatus, type RegistryXray, type UnresolvedNodeAssignments,
} from './node-registry-panel-state'
import {
  NodeRegistryDiagnostics, NodeRegistryHeader, NodeRegistryOverview, NodeRegistryStatusNotes, NodeRegistrySubNavigation,
  RevokeNodeRegistration, type RegistryTranslate,
} from './node-registry-panel-overview'
import { NodeRegistryXraySection } from './node-registry-panel-xray'

type RegistryEntryContext = {
  admin: RegistryAdmin
  access: NodeRegistryAccess
  detailTab: RegistryPanelTab
  returnStatus: RegistryReturnStatus
  t: RegistryTranslate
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
  const { node, admin, access, detailTab, returnStatus, t, xray, renaming, decisions, receipts, observations, wssCheckedAt } = props
  const { canRead, canApprove, canManageXray, canBindTLS, canReadEvents } = access
  const approved = node.status === 'approved'
  const overview = detailTab === 'overview'
  const canSync = approved && canManageXray && hasScopeAll(admin, 'subscriptions', 'read')
  return (
    <div className="min-w-0 space-y-4">
      <div className="min-w-0 space-y-3">
        {overview && <NodeRegistryOverview {...{ node, canApprove, t, renaming, observations, wssCheckedAt }} />}
        <NodeRegistrySubNavigation {...{ node, canApprove, canSync, detailTab, returnStatus, t }} />
        {detailTab === 'cores' && approved && <NodeCoreInventory key={node.node_uuid} node={node} returnStatus={returnStatus} canManage={canManageXray} />}
        <NodeRegistryStatusNotes {...{ detailTab, node, t, canManageXray }} />
        {detailTab === 'diagnostics' && <NodeRegistryDiagnostics {...{ node, canReadEvents, t, observations, wssCheckedAt }} />}
      </div>
      {detailTab === 'operations' && canSync &&
        <NodeSubscriptionSync key={node.node_uuid} nodeUuid={node.node_uuid} nodeName={node.display_name} t={t} />}
      {isRegistryXrayTab(detailTab) && canManageXray && approved && <NodeRegistryXraySection {...{ node, detailTab, canBindTLS, xray }} />}
      {detailTab === 'core-versions' && approved && canRead && <NodeCoreVersions node={node}
        canManage={canManageXray && hasPermission(admin, 'cores', 'read')} unresolved={receipts.unresolvedProfiles[node.node_uuid]} />}
      {detailTab === 'blazecore' && approved && canRead && nodeSupportsCore(node, 'blazecore') && <RegistryBlazeSection {...{ node, admin, access, receipts }} />}
      {overview && canApprove && node.status === 'pending' && (
        <Button size="sm" disabled={decisions.loading} onClick={() => void decisions.decide(node.node_uuid, 'approve')}>{t('nodes.details.approve')}</Button>
      )}
      {detailTab === 'operations' && canApprove && node.status !== 'revoked' && <RevokeNodeRegistration node={node} actions={decisions} t={t} />}
    </div>
  )
}

/** Node details and capability-scoped Core controls. */
export default function NodeRegistryPanel({ detailNodeUuid }: { detailNodeUuid: string }) {
  const { admin } = useAdmin()
  const [searchParams] = useSearchParams()
  const detailTab = validNodeDetailTab(searchParams.get('tab'))
  const returnStatus = validRegistrationFilter(searchParams.get('returnStatus'))
  const { t } = useTranslation()
  const access = nodeRegistryAccess(admin)
  const { canRead, canReadWss, canApprove, canManageXray } = access
  const { node: currentNode, status, observations, wssCheckedAt, refresh } = useNodeRegistration(detailNodeUuid, canRead, canReadWss)
  const receipts = useUnresolvedNodeAssignments()
  const renaming = useNodeRenaming(canApprove, refresh)
  const decisions = useNodeDecision(canApprove, refresh)
  const xray = useNodeXrayRuntime(canManageXray)
  const returnUrl = returnStatus === 'all' ? '/nodes' : '/nodes?status=' + returnStatus

  useOpenedRegistrySection({ detailNodeUuid, detailTab, currentNode, canManageXray, xray })

  if (!canRead) return <Alert variant="destructive" className="m-4 w-auto sm:mx-6">
    <AlertDescription>{t('nodes.details.noAccess')}</AlertDescription>
  </Alert>

  const context = { admin, access, detailTab, returnStatus, t, xray, renaming, decisions, receipts, observations, wssCheckedAt }
  return (
    <div className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
      <NodeRegistryHeader {...{ currentNode, returnUrl, t, detailTab, returnStatus, refresh }} loading={decisions.loading} canManageRegistration={canApprove} />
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

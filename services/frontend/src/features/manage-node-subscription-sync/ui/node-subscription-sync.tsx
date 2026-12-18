import type { TFunction } from 'i18next'
import { useNodeSubscriptionSync } from '../model/use-node-subscription-sync'
import { NodeSubscriptionSyncView } from './node-subscription-sync-view'

export function NodeSubscriptionSync({ nodeUuid, nodeName, t }: { nodeUuid: string; nodeName: string; t: TFunction }) {
  const model = useNodeSubscriptionSync(nodeUuid)
  return <NodeSubscriptionSyncView {...model} nodeName={nodeName} t={t} />
}

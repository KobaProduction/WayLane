import { $fetch } from '@/shared/api/http'
import { syncQueuedReceipt, syncSnapshot, type NodeSubscriptionSyncTarget } from '../model/node-subscription-sync'

function nodeSyncPath(uuid: string): string {
  return '/api/node-registry/' + encodeURIComponent(uuid) + '/xray/subscriptions/sync'
}

export async function readSubscriptionSync(uuid: string) {
  const snapshot = syncSnapshot.parse(await $fetch<unknown>(nodeSyncPath(uuid), { retry: 0 }))
  if (snapshot.node_uuid !== uuid) throw new Error('Unconfirmed subscription sync scope')
  return snapshot
}

export async function queueSubscriptionSync(target: NodeSubscriptionSyncTarget) {
  const response = await $fetch.raw<unknown>(nodeSyncPath(target.nodeUuid), {
    method: 'POST', retry: 0,
    body: {
      expected_generation: target.generation,
      expected_source_core_id: target.sourceCoreId,
      confirmed: true,
    },
  })
  const receipt = syncQueuedReceipt.parse(response._data)
  if (response.status !== 202 || receipt.node_uuid !== target.nodeUuid || receipt.engine !== target.engine
    || receipt.source_core_id !== target.sourceCoreId || receipt.generation !== target.generation + 1) {
    throw new Error('Unconfirmed subscription sync receipt')
  }
  return receipt
}

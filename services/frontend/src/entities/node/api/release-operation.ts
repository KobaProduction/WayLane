import { z } from 'zod'
import type { NodeOperationInput } from '@/shared/api/generated'
import { $fetch } from '@/shared/api/http'
import { nodeOperationStatuses, type NodeOperationIntent, type NodeReleaseOperation } from '../model/node-lifecycle-operation'

const nullableText = z.string().nullish().transform(value => value ?? null)
const releaseSnapshot = z.object({
  node_uuid: z.string().min(1),
  operation_id: nullableText,
  generation: z.number().int().safe().nonnegative(),
  action: z.enum(['update', 'reconnect']).nullish().transform(value => value ?? null),
  status: z.enum(nodeOperationStatuses),
  image: nullableText,
  previous_image: nullableText,
  phase: nullableText,
  progress: z.number().min(0).max(100).nullish().transform(value => value ?? null),
  error_code: nullableText,
  updated_at: nullableText,
})

export function decodeNodeReleaseSnapshot(uuid: string, value: unknown): NodeReleaseOperation {
  const snapshot = releaseSnapshot.safeParse(value)
  if (!snapshot.success || snapshot.data.node_uuid !== uuid) throw new Error('Не удалось подтвердить состояние операции узла')
  return snapshot.data
}

export function nodeOperationRequestBody(intent: NodeOperationIntent): NodeOperationInput {
  const expected_generation = intent.expectedGeneration
  return intent.action === 'update'
    ? { action: 'update', expected_generation, image: intent.image }
    : { action: 'reconnect', expected_generation }
}

const nodeOperationUrl = (uuid: string) => '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/operation'

export async function readNodeReleaseOperation(uuid: string) {
  return decodeNodeReleaseSnapshot(uuid, await $fetch<unknown>(nodeOperationUrl(uuid)))
}

export function decodeNodeReleaseReceipt(intent: NodeOperationIntent, value: unknown): NodeReleaseOperation {
  const snapshot = decodeNodeReleaseSnapshot(intent.uuid, value)
  const expectedImage = intent.action === 'update' ? intent.image : null
  if (snapshot.action !== intent.action || snapshot.generation !== intent.expectedGeneration + 1 ||
      snapshot.status !== 'pending' || !snapshot.operation_id || snapshot.image !== expectedImage) {
    throw new Error('Постановка операции в очередь не подтверждена')
  }
  return snapshot
}

export async function sendNodeReleaseOperation(intent: NodeOperationIntent) {
  const result = await $fetch<unknown>(nodeOperationUrl(intent.uuid), {
    method: 'POST', body: nodeOperationRequestBody(intent), retry: 0,
  })
  return decodeNodeReleaseReceipt(intent, result)
}

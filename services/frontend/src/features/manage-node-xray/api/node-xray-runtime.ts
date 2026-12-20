import { $fetch } from '@/shared/api/http'

function nodeXrayPath(uuid: string): string {
  return '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray'
}

export function applySavedNodeXrayCore(uuid: string, coreId: number, generation: number) {
  return $fetch(nodeXrayPath(uuid) + '/from-core', {
    method: 'PUT', retry: 0,
    body: { core_id: coreId, expected_generation: generation },
  })
}

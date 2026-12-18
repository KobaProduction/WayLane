import type { EditorCoreOption, XrayInboundInfo, XrayStatus, XrayUsageState } from '@/entities/node'
import { $fetch } from '@/shared/api/http'
import { nodeXrayCommandBody, nodeXrayInboundUserReplacement, type XrayCommandDraft } from '../model/node-xray-runtime-command'

function nodeXrayPath(uuid: string): string {
  return '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray'
}

export function readNodeXrayState(uuid: string) {
  return $fetch<XrayStatus>(nodeXrayPath(uuid))
}

export function readNodeXrayInbounds(uuid: string) {
  return $fetch<{ inbounds: XrayInboundInfo[] }>(nodeXrayPath(uuid) + '/inbounds')
}

export function readNodeXrayUsage(uuid: string) {
  return $fetch<XrayUsageState>(nodeXrayPath(uuid) + '/usage')
}

export function readNodeXrayManagedInbounds(uuid: string) {
  return $fetch<{ inbound_tags: string[] }>(nodeXrayPath(uuid) + '/managed-inbounds')
}

export function readSavedXrayCoreOptions() {
  return $fetch<{ cores: EditorCoreOption[] }>('/api/cores/simple?all=true')
}

export function setNodeXrayManagedInbound(uuid: string, tag: string, enabled: boolean, generation: number) {
  const path = nodeXrayPath(uuid) + '/managed-inbounds/' + encodeURIComponent(tag)
  return $fetch(path, {
    method: enabled ? 'PUT' : 'DELETE',
    ...(enabled ? { body: { expected_generation: generation } } : { query: { expected_generation: generation } }),
  })
}

export function applySavedNodeXrayCore(uuid: string, coreId: number, generation: number) {
  return $fetch(nodeXrayPath(uuid) + '/from-core', {
    method: 'PUT',
    body: { core_id: coreId, expected_generation: generation },
  })
}

export function synchronizeSavedNodeXrayRouting(uuid: string, coreId: number, generation: number) {
  return $fetch(nodeXrayPath(uuid) + '/routing/from-core', {
    method: 'PUT',
    body: { core_id: coreId, expected_generation: generation },
  })
}

export function sendNodeXrayCommand(uuid: string, draft: XrayCommandDraft) {
  return $fetch(nodeXrayPath(uuid), { method: 'PUT', body: nodeXrayCommandBody(draft) })
}

export function replaceNodeXrayInboundUsers(uuid: string, tag: string, source: string, generation: number | undefined) {
  const { inboundTag, body } = nodeXrayInboundUserReplacement(tag, source, generation)
  return $fetch(nodeXrayPath(uuid) + '/inbounds/' + encodeURIComponent(inboundTag) + '/users', { method: 'PUT', body })
}

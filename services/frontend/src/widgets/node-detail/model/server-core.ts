import type { NodeRegistration } from '@/entities/node'
import { compatibleConfiguration, type serverAction } from './server-selection'
import type { ConfigurationOption } from '@/entities/core-config'
import { applySavedNodeXrayCore } from '@/features/manage-node-xray'
import { $fetch } from '@/shared/api/http'
import { buildBlazePreview } from './use-blaze-node-panel'
import { type Lifecycle, type Profile } from './blaze-node-profile'

async function preview(node: NodeRegistration, base: string, generation: number, option: ConfigurationOption) {
  const lifecycle = await $fetch<Lifecycle>(base, { retry: 0 })
  if (!option.saved || lifecycle.generation !== generation || lifecycle.status !== 'running' ||
    lifecycle.applied_generation !== generation) throw new Error('BlazeCore unavailable')
  const profile = await $fetch<Profile>(base + '/profile', { retry: 0 })
  return buildBlazePreview(node, lifecycle, profile, option.saved)
}

async function applyXray(node: NodeRegistration, option: ConfigurationOption, generation: number) {
  if (!option.saved) return applySavedNodeXrayCore(node.node_uuid, Number(option.id), generation)
  if (!option.portable) throw new Error('Unsupported Xray configuration')
  return $fetch('/api/node-registry/nodes/' + encodeURIComponent(node.node_uuid) + '/xray/from-document', {
    method: 'PUT', retry: 0,
    body: { config_id: option.id, expected_revision: option.saved.revision, expected_generation: generation },
  })
}

export async function submitServerAction(node: NodeRegistration, step: ReturnType<typeof serverAction>, option: ConfigurationOption) {
  const base = '/api/node-registry/nodes/' + encodeURIComponent(node.node_uuid)
  const generation = step.row?.generation ?? 0
  if (step.action !== 'apply' || !compatibleConfiguration(step.row.engine, option)) throw new Error('Invalid assignment')
  if (step.row.engine === 'xray') {
    await applyXray(node, option, generation)
  } else {
    return preview(node, base + '/blazecore', generation, option)
  }
  return null
}

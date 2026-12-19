import type { StandaloneCoreId } from '@/entities/node'
import { $fetch } from '@/shared/api/http'
import { queuedGeneration, type BlazeInstall } from '../model/blaze-install'

type Target = { engine: StandaloneCoreId; expected_generation: number }
type Choice = { release_id: string; catalog_revision: string; expected_digest?: string | null }
type Operation = 'logs' | 'restart' | 'install' | 'reset'
type Event = { time: string; level: string; event: string }
type Receipt = { operation_id: string; engine: StandaloneCoreId; generation: number; status: string; events: Event[] }
export type Command = { uuid: string; operation: Operation; target: Target; choice?: Choice }

async function waitForReceipt(path: string, receipt: Receipt, signal?: AbortSignal) {
  const started = Date.now()
  let result = receipt
  while (['pending', 'sent'].includes(result.status) && Date.now() - started < 310000) {
    await new Promise(resolve => setTimeout(resolve, 1200))
    result = await $fetch<Receipt>(path + '/' + receipt.operation_id, { retry: 0, signal })
    if (result.operation_id !== receipt.operation_id || result.generation !== receipt.generation ||
      result.engine !== receipt.engine) throw new Error('Mismatched command')
  }
  if (result.status !== 'ok') throw new Error('Unconfirmed command')
  return result.events
}

export async function queueBlazeRelease(base: string, command: BlazeInstall, signal?: AbortSignal) {
  const receipt = await $fetch<unknown>(base, { method: 'PUT', body: command, retry: 0, timeout: 90000, signal })
  return queuedGeneration(command, receipt)
}

export async function runCommand({ uuid, operation, target, choice }: Command, signal?: AbortSignal) {
  const base = '/api/node-registry/nodes/' + encodeURIComponent(uuid)
  if (operation === 'reset' && target.engine === 'blazecore') {
    await $fetch(base + '/blazecore', { method: 'PUT', retry: 0, body: { action: 'stop', expected_generation: target.expected_generation } })
    return []
  }
  if (operation === 'install' && target.engine === 'blazecore') {
    if (!choice?.expected_digest) throw new Error('No verified image')
    const { release_id: id, catalog_revision, expected_digest } = choice
    await queueBlazeRelease(base + '/blazecore', {
      action: 'deploy', expected_generation: target.expected_generation, release: { id, catalog_revision, expected_digest },
    }, signal)
    return []
  }
  const path = base + '/runtime/' + operation
  const receipt = await $fetch<Receipt>(path, { method: 'POST', retry: 0, timeout: 90000, body: { ...target, ...choice }, signal })
  return waitForReceipt(path, receipt, signal)
}

import type { StandaloneCoreId } from '@/entities/node'
import { followPower, type PowerStage } from './power-progress'
import { $fetch } from '@/shared/api/http'
import { queuedGeneration, type BlazeInstall } from '../model/blaze-install'

type Target = { engine: StandaloneCoreId; expected_generation: number }
type Choice = { release_id: string; catalog_revision: string; expected_digest?: string | null }
export type PowerAction = 'restart' | 'enable' | 'disable'
type Operation = PowerAction | 'install'
type Event = { time: string; level: string; event: string }
type Receipt = { operation_id: string; engine: StandaloneCoreId; generation: number; status: string; events: Event[] }
export type Command = { uuid: string; operation: Operation; target: Target; choice?: Choice; progress?: (stage: PowerStage) => void }

async function waitForReceipt(path: string, receipt: Receipt, signal?: AbortSignal, wait?: () => Promise<void>) {
  const started = Date.now()
  let result = receipt
  while (['pending', 'sent'].includes(result.status) && Date.now() - started < 310000) {
    if (wait) await wait()
    else await new Promise(resolve => setTimeout(resolve, 1200))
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

export async function runCommand({ uuid, operation, target, choice, progress }: Command, signal?: AbortSignal) {
  const base = '/api/node-registry/nodes/' + encodeURIComponent(uuid)
  if (operation === 'install') {
    if (!choice) throw new Error('Missing release')
    const receipt = await enqueueCoreInstall(uuid, target, choice, signal)
    return receipt ? waitForReceipt(base + '/runtime/install', receipt, signal) : []
  }
  const path = base + '/runtime/' + operation
  const feed = followPower(base, target, progress)
  try {
    await feed.ready()
    const receipt = await $fetch<Receipt>(path, { method: 'POST', retry: 0, timeout: 90000, body: target, signal })
    if (receipt.engine !== target.engine || receipt.generation !== target.expected_generation) throw new Error('Unexpected receipt')
    return await waitForReceipt(path, receipt, signal, feed.wait)
  } finally { feed.close() }
}

export async function enqueueCoreInstall(uuid: string, target: Target, choice: Choice, signal?: AbortSignal) {
  const base = '/api/node-registry/nodes/' + encodeURIComponent(uuid)
  if (target.engine === 'blazecore') {
    const { release_id: id, catalog_revision, expected_digest } = choice
    if (!expected_digest) throw new Error('Missing image')
    await queueBlazeRelease(base + '/blazecore', { action: 'deploy', expected_generation: target.expected_generation,
      release: { id, catalog_revision, expected_digest } }, signal)
    return
  }
  const receipt = await $fetch<Receipt>(base + '/runtime/install', {
    method: 'POST', retry: 0, timeout: 90000, signal, body: { ...target, ...choice },
  })
  if (receipt.engine !== target.engine || receipt.generation !== target.expected_generation + 1) throw new Error('Unexpected install receipt')
  return receipt
}

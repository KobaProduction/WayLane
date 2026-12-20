import { confirmedRunning, confirmedStopped, followRuntime, readAssignments, runtimeStage, type ServerAssignment, type StandaloneCoreId } from '@/entities/node'
import { $fetch } from '@/shared/api/http'
import type { InstallImage } from '@/entities/core-release'
import type { ConfigurationOption } from '@/entities/core-config'

const stages = ['stopping', 'pulling', 'verifying', 'starting'] as const
export type Stage = typeof stages[number] | 'staging' | 'ready' | 'checking' | 'checking_state' | 'restarting' | 'preparing' | 'installing' | 'configuring' | 'restoring' | 'complete'
export type Progress = (stage: Stage) => void
type Target = { engine: StandaloneCoreId; generation: number }

export function readProgress(data: unknown, target?: Target) {
  return runtimeStage(data, target, stages)
}

export async function assignmentRows(uuid: string) {
  return (await readAssignments(AbortSignal.timeout(15000))).get(uuid) ?? []
}

export function matchReceipt(rows: ServerAssignment[], target: Target, stop: boolean) {
  const row = rows.find(item => item.engine === target.engine)
  if (!row || row.generation < target.generation) return
  if (row.generation !== target.generation || row.runtime_status === 'error') throw new Error('Unconfirmed generation')
  if (stop ? confirmedStopped(row) : confirmedRunning(row)) return row
}

export type SwitchReceipt = Target & { operation_id: string; request_id?: string; status: string; version: string }
export const switchFinished = (result: SwitchReceipt) => ['ok', 'error', 'restored', 'recovery_failed'].includes(result.status)
const base = (uuid: string) => '/api/node-registry/nodes/' + encodeURIComponent(uuid)

export function readSwitch(uuid: string, signal?: AbortSignal) {
  return $fetch<SwitchReceipt | null>(base(uuid) + '/runtime/switch', { signal, retry: 0, timeout: 15000 })
}

type Change = Target & { current: ServerAssignment; image?: InstallImage; config?: ConfigurationOption }

function releaseSelection(engine: StandaloneCoreId, image?: InstallImage) {
  if (!image) return {}
  const { release_id, catalog_revision, expected_digest } = image.choice
  return engine === 'blazecore' ? { release: { id: release_id, catalog_revision, expected_digest } } : { release_id, catalog_revision }
}

export function switchPayload(change: Change) {
  const { current, image, engine, generation, config } = change
  return {
    source: {
      engine: current.engine, generation: current.generation, status: current.runtime_status,
      config_id: current.config_id, profile_revision: current.profile_revision, source_config_revision: current.source_config_revision,
    },
    target: { engine, expected_generation: generation, ...releaseSelection(engine, image) },
    config: config && { id: config.id, revision: config.saved?.revision },
  }
}

export async function startSwitch(uuid: string, change: Change) {
  const body = switchPayload(change)
  const requestId = crypto.randomUUID()
  try {
    return await $fetch<SwitchReceipt>(base(uuid) + '/runtime/switch', {
      method: 'POST', retry: 0, timeout: 90000, body: { ...body, request_id: requestId },
    })
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status && status < 500) throw error
    const receipt = await readSwitch(uuid)
    if (!receipt || receipt.request_id !== requestId) throw error
    return receipt
  }
}

export function switchStage(value: string): Stage {
  if (value === 'checking' || value === 'configuring') return 'configuring'
  if (value === 'staging' || value === 'stopping' || value === 'installing') return value
  return 'restoring'
}

export function verifySwitch(result: SwitchReceipt | null, expected: SwitchReceipt) {
  if (!expected.operation_id || !result || result.operation_id !== expected.operation_id || result.engine !== expected.engine ||
    result.generation !== expected.generation || result.version !== expected.version) throw new Error('Core changed')
  return result
}

export function followCore(uuid: string, report: Progress) {
  let target: Target | undefined
  const stream = followRuntime(base(uuid), data => {
    const stage = readProgress(data, target)
    if (stage === 'changed') return true
    if (stage) report(stage)
    return false
  })
  async function receipt(next: Target, stop = false) {
    const until = Date.now() + 315000
    while (Date.now() < until) {
      const row = matchReceipt(await assignmentRows(uuid), next, stop)
      if (row) return row
      await stream.wait()
    }
    throw new Error('Receipt timed out')
  }
  return { ...stream, receipt, watch: (next: Target) => { target = next } }
}

export async function observeSwitch(uuid: string, expected: SwitchReceipt, feed: ReturnType<typeof followCore>, report: Progress) {
  const until = Date.now() + 1500000
  feed.watch(expected)
  let result = expected
  while (!switchFinished(result) && Date.now() < until) {
    report(switchStage(result.status))
    await feed.wait()
    const current = await readSwitch(uuid).catch(() => undefined)
    if (current !== undefined) result = verifySwitch(current, expected)
  }
  if (result.status !== 'ok') throw new Error(result.status)
}

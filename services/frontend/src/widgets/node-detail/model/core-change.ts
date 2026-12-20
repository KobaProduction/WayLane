import { confirmedDisabled, confirmedRunning, selectedAssignments, type NodeRegistration, type ServerAssignment, type StandaloneCoreId } from '@/entities/node'
import { readConfigurationOptions, type ConfigurationOption } from '@/entities/core-config'
import { applyConfirmedPlan, isUnresolvedAssignment } from '@/features/apply-core-profile'
import { attemptXrayInstall, readXrayVersion } from '@/features/manage-core-versions'
import { getAuthToken } from '@/shared/lib/authStorage'
import { assignmentRows, enqueueCoreInstall, followCore, observeSwitch, runCommand, startSwitch, type Progress } from '@/features/manage-server-runtime'
import { unchangedReview, type InstallImage, readImages } from '@/entities/core-release'
import { submitServerAction } from './server-core'
import { canUpgradeXrayInPlace, requiresConfiguration, requiresReinstall, compatibleConfiguration } from './server-selection'
import type { UnresolvedNodeAssignment } from './use-blaze-node-panel'

export type CoreChange = {
  node: NodeRegistration; engine: StandaloneCoreId; generation: number
  current?: ServerAssignment; image: InstallImage; config?: ConfigurationOption
}

type Resume = Omit<CoreChange, 'image' | 'current'> & { current: ServerAssignment; image?: never }
export type CoreRequest = CoreChange | Resume

export function matchesCoreReview(review: CoreRequest | undefined, change: CoreRequest | undefined): review is CoreRequest {
  if (!review || !change || review.node.node_uuid !== change.node.node_uuid || review.engine !== change.engine) return false
  if (review.current?.engine !== change.current?.engine || review.current?.generation !== change.current?.generation) return false
  if (review.config?.id !== change.config?.id || review.config?.engine !== change.config?.engine ||
      review.config?.saved?.revision !== change.config?.saved?.revision) return false
  if (review.image) return unchangedReview(review, change.image, change.generation)
  return !change.image && review.generation === change.generation
}

type Job = CoreChange & {
  report: Progress; stream: ReturnType<typeof followCore>; check: () => void
  unresolved: (value: UnresolvedNodeAssignment) => void
}

const path = (node: NodeRegistration) => '/api/node-registry/nodes/' + encodeURIComponent(node.node_uuid)

export function sameAssignment(current: ServerAssignment | undefined, active: ServerAssignment[]) {
  if (!current) return active.length === 0
  const [row] = active
  return active.length === 1 && (confirmedRunning(row) || confirmedDisabled(row)) &&
    row.runtime_status === current.runtime_status && row.engine === current.engine && row.generation === current.generation &&
    row.core_version === current.core_version && row.config_id === current.config_id && row.profile_revision === current.profile_revision &&
    row.source_config_revision === current.source_config_revision && row.reinstall_required === current.reinstall_required && !row.switch
}

async function verifyAssignments({ current, engine, generation, node }: CoreRequest) {
  const rows = await assignmentRows(node.node_uuid)
  const active = selectedAssignments(rows).filter(row => !(row.retry_install && row.engine === engine && !current))
  if (!sameAssignment(current, active)) throw new Error('Core changed')
  if ((rows.find(row => row.engine === engine)?.generation ?? 0) !== generation) throw new Error('Stale generation')
}

async function verifyConfiguration({ config, engine }: CoreRequest) {
  if (!config) return
  const options = await readConfigurationOptions(AbortSignal.timeout(15000))
  const fresh = options.find(row => row.id === config.id && row.engine === config.engine)
  if (!fresh || !compatibleConfiguration(engine, fresh) || fresh.saved?.revision !== config.saved?.revision) {
    throw new Error('Core changed')
  }
}

async function verifyTarget(job: CoreRequest) {
  const { node, engine, image, generation } = job
  await Promise.all([verifyAssignments(job), verifyConfiguration(job)])
  if (!image) return
  const images = await readImages(node.node_uuid, engine, AbortSignal.timeout(60000))
  const fresh = images.find(row => row.id === image.id)
  if (!unchangedReview({ image, generation }, fresh, generation)) throw new Error('Image changed')
}

async function changeXray(job: Job & { current: ServerAssignment }) {
  const { node, generation, image, current } = job
  const scope = { nodeUuid: node.node_uuid, base: path(node) + '/xray' }
  const signal = AbortSignal.timeout(315000)
  const { receipt } = await readXrayVersion(scope, signal)
  const input = { release_id: image.id, catalog_revision: image.choice.catalog_revision, expected_generation: generation }
  job.stream.watch({ engine: 'xray', generation })
  job.report('installing')
  const result = await attemptXrayInstall({ scope, signal, sent: false, permits: () => { job.check(); return true },
    choice: { input, version: image.tag.slice(1), previousId: receipt?.operation_id ?? null },
    accept: read => { if (read.receipt?.phase === 'confirming') job.report('starting') },
  })
  if (result) throw new Error('Xray change unconfirmed')
  const rows = selectedAssignments(await assignmentRows(node.node_uuid))
  const [active] = rows
  if (rows.length !== 1 || !confirmedRunning(active) || active.engine !== 'xray' || active.core_version !== image.tag.slice(1) ||
    active.generation <= generation || active.config_id !== current.config_id || active.profile_revision !== current.profile_revision) {
    throw new Error('Core changed')
  }
}

async function install(job: Job) {
  const { generation, engine, image, node, stream } = job
  const target = { engine, generation: generation + 1 }
  stream.watch(target)
  job.check()
  job.report('installing')
  await enqueueCoreInstall(node.node_uuid, { engine, expected_generation: generation }, image.choice)
  return stream.receipt(target)
}

type Execution = Pick<Job, 'stream' | 'check' | 'report' | 'unresolved' | 'node'>

async function resumeCore(input: Resume, job: Pick<Execution, 'report' | 'check'>) {
  const { current, engine, generation, node } = input
  const target = { engine, expected_generation: generation }
  await runCommand({ uuid: node.node_uuid, operation: 'enable', target, progress: job.report })
  job.check()
  const [row] = selectedAssignments(await assignmentRows(node.node_uuid))
  if (!confirmedRunning(row) || row.generation !== generation || row.engine !== engine || row.core_version !== current.core_version ||
    (input.config && requiresConfiguration(row, input.config))) throw new Error('Core changed')
}

async function configure(job: Execution, row: ServerAssignment, option: ConfigurationOption) {
  job.report('configuring')
  const target = { engine: row.engine, generation: row.generation + 1 }
  job.stream.watch(target)
  const preview = await submitServerAction(job.node, { action: 'apply', row }, option)
  if (!preview) {
    const applied = await job.stream.receipt(target)
    if (requiresConfiguration(applied, option)) throw new Error('Configuration changed')
    return
  }
  job.check()
  const item = await applyConfirmedPlan(preview.url, preview.item, preview.config.revision)
  if (isUnresolvedAssignment(item)) job.unresolved({ url: preview.url, item })
  if (item.plan.status !== 'applied') throw new Error('Assignment not confirmed')
}

async function switchCore(input: CoreRequest & { current: ServerAssignment }, job: Execution) {
  await job.stream.ready()
  job.check()
  const version = input.image ? input.image.tag.slice(1) : input.current.core_version
  job.report('staging')
  const result = await startSwitch(input.node.node_uuid, input)
  if (result.generation !== input.generation + 1 || result.engine !== input.engine || result.version !== version) throw new Error('Core changed')
  await observeSwitch(input.node.node_uuid, result, job.stream, job.report)
}

async function executeChange(input: CoreRequest, job: Execution) {
  const { current, config, engine } = input
  job.check()
  if (!input.image) {
    if (!confirmedDisabled(current) || current.engine !== engine || current.generation !== input.generation) throw new Error('Core changed')
    return requiresReinstall(current, config) ? switchCore(input, job) : resumeCore(input, job)
  }
  if (current && !canUpgradeXrayInPlace(current, engine, config)) return switchCore({ ...input, current }, job)
  await job.stream.ready()
  job.check()
  if (current) return changeXray({ ...input, ...job, current })
  const row = await install({ ...input, ...job })
  if (!confirmedRunning(row) || row.engine !== engine || row.core_version !== input.image.tag.slice(1)) throw new Error('Version mismatch')
  job.check()
  if (config) await configure(job, row, config)
}

export async function changeCore(input: CoreRequest, report: Progress, unresolved: Job['unresolved']) {
  const token = getAuthToken()
  const check = () => { if (!token || token !== getAuthToken()) throw new Error('Session changed') }
  let stream: ReturnType<typeof followCore> | undefined
  const job = {
    node: input.node, report, check, unresolved,
    get stream() { return stream ??= followCore(input.node.node_uuid, report) },
  }
  try {
    report(input.image ? 'preparing' : 'checking')
    await verifyTarget(input)
    await executeChange(input, job)
    report('complete')
  } finally { stream?.close() }
}

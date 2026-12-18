import type { Access, Lifecycle, Profile } from './blaze-node-profile'
import {
  confirmableReplacement, confirmedArchiveRuntime, replacementFence,
  type ArchiveRelease, type BlazeReplacement, type PrepareReplacement,
} from './blaze-archive-replacement'
import { confirmedBlazeRuntime } from './blaze-release-catalog'

const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function installBaseline(lifecycle: Lifecycle | null, profile: Profile | null, access: Access | null) {
  const fence = replacementFence(lifecycle, profile)
  const runtime = confirmedArchiveRuntime(lifecycle) ?? confirmedBlazeRuntime(lifecycle)
  if (!fence || !runtime || !profile || !access) return null
  if (access.group_id !== null && (!Number.isSafeInteger(access.group_id) ||
    access.group_id < 1 || access.generation !== fence.expected_generation)) return null
  return { ...fence, core: runtime.image, version: runtime.version, launcher: lifecycle?.launcher_image ?? null,
    source: profile.source_config_id ?? null, sourceRevision: profile.source_config_revision ?? null,
    preset: profile.preset_id ?? null, group: access.group_id }
}

export type InstallBaseline = NonNullable<ReturnType<typeof installBaseline>>
export type InstallChoice = { release: ArchiveRelease; command: PrepareReplacement; baseline: InstallBaseline; previousId: string | null }

export function sameBaseline(left: InstallBaseline, right: InstallBaseline | null): boolean {
  return right !== null && JSON.stringify(left) === JSON.stringify(right)
}

function matchesChoice(op: BlazeReplacement, choice: InstallChoice) {
  const { command, release } = choice
  return op.release_id === command.release_id && op.version === release.version
    && op.archive_digest === command.expected_digest && op.base_generation === command.expected_generation
    && op.base_profile_revision === command.expected_profile_revision
}

export function freshPrepareAcknowledgement(op: BlazeReplacement, choice: InstallChoice, now: number): boolean {
  if (op.phase !== 'preparing' || op.activation_ready || !uuid4.test(op.operation_id) || op.operation_id === choice.previousId) return false
  return matchesChoice(op, choice) && Date.parse(op.expires_at) > now
}

export function sameInstallOperation(left: BlazeReplacement, right: BlazeReplacement): boolean {
  return left.operation_id === right.operation_id && left.node_uuid === right.node_uuid
    && left.release_id === right.release_id && left.version === right.version && left.archive_digest === right.archive_digest
    && left.base_generation === right.base_generation && left.base_profile_revision === right.base_profile_revision
    && left.expires_at === right.expires_at
}

export function preparedForInstall(ack: BlazeReplacement, latest: BlazeReplacement, choice: InstallChoice, now: number): boolean {
  return sameInstallOperation(ack, latest) && matchesChoice(latest, choice) && ack.fingerprint !== latest.fingerprint
    && confirmableReplacement(latest, choice.baseline, now)
}

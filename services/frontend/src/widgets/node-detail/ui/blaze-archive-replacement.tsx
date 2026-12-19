import { CoreVersionSelection, type CoreConfigurationEvidence, type CoreInstallStatus, type CoreVersionEvidence } from '@/features/manage-core-versions'
import { confirmedArchiveRuntime, replacementFence } from '../model/blaze-archive-replacement'
import { fetchBlazeCoreVersions } from '../model/blaze-core-version-catalog'
import { confirmedBlazeRuntime } from '../model/blaze-release-catalog'
import {
  archiveNodeCapable, replacementWriteObserved, useBlazeArchiveReplacement, type BlazeArchiveTarget,
} from '../model/use-blaze-archive-replacement'

type View = ReturnType<typeof useBlazeArchiveReplacement>

function versionEvidence(state: BlazeArchiveTarget, view: View): CoreVersionEvidence | null {
  const measured = confirmedArchiveRuntime(state.lifecycle) ?? confirmedBlazeRuntime(state.lifecycle)
  if (state.error || view.reads.operation.failed || view.write.confirming) {
    return measured?.version ? { version: measured.version, current: false } : null
  }
  if (view.accepted && measured?.version) return { version: measured.version, current: true }
  if (view.baseline?.version) return { version: view.baseline.version, current: view.baseline.current }
  if (view.reads.operation.pending || view.current || !measured?.version) return null
  return { version: measured.version, current: true }
}

function journalNotification(view: View): CoreInstallStatus | null {
  const phase = view.current?.phase
  if (view.accepted || view.rollbackConfirmed) return null
  if (phase === 'rollback_unknown' || (phase === 'rolled_back' && !view.rollbackConfirmed)) return 'unknown'
  if (phase === 'failed' || phase === 'expired') return 'failed'
  if (phase === 'prepared' && !view.write.busy) return 'failed'
  return phase || view.write.busy ? 'waiting' : null
}

function installNotification(state: BlazeArchiveTarget, view: View): CoreInstallStatus | null {
  const { result } = view.write
  if (result === 'cancelled' || result === 'unknown' || result === 'stale') return result
  if (state.error || (state.canManage && view.reads.operation.failed)) return 'unknown'
  if (result === 'rejected' || result === 'not-ready') return 'failed'
  return journalNotification(view)
}

function scopedBlazeVersions(state: BlazeArchiveTarget, view: View) {
  const canRun = archiveNodeCapable(state)
  const { value } = view.reads.catalog
  const allowed = new Set(value?.releases.filter(row => row.archive_digest !== view.activeDigest).map(row => row.id))
  return value?.officialOptions?.map(row => ({ ...row, selectable: row.selectable && canRun && allowed.has(row.id) })) ?? []
}

async function refreshBlazeSelection(view: View) {
  const { reads, write } = view
  const fresh = await reads.refreshAll()
  if (!fresh || write.busy) return
  if (write.result !== 'unknown' || replacementWriteObserved(write.attempt, fresh.value)) write.setResult('idle')
}

function blazeConfiguration(state: BlazeArchiveTarget): CoreConfigurationEvidence {
  const { lifecycle, profile } = state
  if (state.busy) return { status: 'loading' }
  if (state.error || !profile || !replacementFence(lifecycle, profile)) return { status: 'unavailable' }
  if (!profile.configured) return { status: 'notAssigned' }
  const id = profile.source_config_id
  if (id === null) return { status: 'onNode' }
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return { status: 'unavailable' }
  const revision = profile.source_config_revision
  return { status: 'assigned', id, revision: typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0 ? revision : undefined }
}

type Props = { state: BlazeArchiveTarget; configurationHref?: string }

export function BlazeArchiveReplacement({ state, configurationHref }: Props) {
  const view = useBlazeArchiveReplacement(state, fetchBlazeCoreVersions)
  const { catalog } = view.reads
  const status = catalog.pending ? 'loading' : catalog.failed || catalog.value?.status === 'unavailable' ? 'unavailable' : 'ready'
  return <CoreVersionSelection status={status} nightly={catalog.value?.nightly} versions={scopedBlazeVersions(state, view)}
    selected={view.selectedId} select={view.select} evidence={versionEvidence(state, view)}
    configuration={blazeConfiguration(state)} configurationHref={state.node.capabilities.includes('blazecore.private-socks.v1') ? configurationHref : undefined}
    installStatus={installNotification(state, view)} busy={view.write.busy} canInstall={state.canManage}
    install={view.choice ? () => { if (view.choice) view.write.install(view.choice) } : null}
    refresh={() => void refreshBlazeSelection(view)} />
}

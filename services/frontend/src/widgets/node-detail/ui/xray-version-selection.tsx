import { useState } from 'react'
import { useAdmin } from '@/entities/administrator'
import type { NodeRegistration } from '@/entities/node'
import {
  CoreVersionSelection, hasEarlierMeasuredXrayVersion, isXrayInstallPending, runningXrayGeneration, selectableOfficialRelease, useCoreVersionCatalog,
  useXrayVersionInstall, versionOptions, type CoreConfigurationEvidence, type CoreInstallStatus, type OfficialCoreCatalog, type XrayInstallChoice,
} from '@/features/manage-core-versions'

type View = ReturnType<typeof useXrayVersionInstall>

function supportsXrayRelease(node: NodeRegistration) {
  return node.capabilities.includes('xray.protobuf.binary')
}

function currentSelection(catalog: OfficialCoreCatalog | null, id: string) {
  if (!catalog) return null
  const release = catalog.releases.find(row => row.id === id && selectableOfficialRelease(catalog, row))
  return release ? { id, version: release.version, revision: catalog.catalog_revision } : null
}

type Choice = ReturnType<typeof currentSelection>
function xrayChoice(view: View, selection: Choice): XrayInstallChoice | null {
  const { receipt, runtime, failed, loading } = view.read
  if (!selection || !runtime || !runningXrayGeneration(runtime) || failed || loading || view.outcome || view.busy) return null
  if (isXrayInstallPending(receipt) || receipt?.phase === 'rollback_unknown') return null
  if (view.evidence?.current && view.evidence.version === selection.version) return null
  return { input: { release_id: selection.id, catalog_revision: selection.revision, expected_generation: runtime.generation },
    version: selection.version, previousId: receipt?.operation_id ?? null }
}

function xrayStatus(view: View): CoreInstallStatus | null {
  if (view.outcome) return view.outcome
  if (view.read.failed || view.read.receipt?.phase === 'rollback_unknown') return 'unknown'
  if (isXrayInstallPending(view.read.receipt)) return 'waiting'
  if (view.read.receipt?.phase === 'running') return view.evidence?.current || hasEarlierMeasuredXrayVersion(view.read) ? null : 'unknown'
  if (view.read.receipt?.phase === 'failed' || view.read.receipt?.phase === 'expired' || view.read.receipt?.phase === 'rolled_back') return 'failed'
  return null
}

function xrayConfiguration(view: View): CoreConfigurationEvidence {
  const { runtime, loading, failed } = view.read
  if (loading) return { status: 'loading' }
  if (failed || !runtime || !runningXrayGeneration(runtime) || runtime.source_core_id === undefined) return { status: 'unavailable' }
  if (runtime.source_core_id === null) return { status: 'onNode' }
  return { status: 'assigned', id: String(runtime.source_core_id) }
}

type Props = { node: NodeRegistration; canManage: boolean; configurationHref?: string }

export function XrayVersionSelection({ node, canManage, configurationHref }: Props) {
  const { admin } = useAdmin()
  const [selected, select] = useState('')
  const nodeUuid = node.node_uuid
  const catalog = useCoreVersionCatalog(nodeUuid, 'xray')
  const selection = currentSelection(catalog.value, selected)
  const supported = supportsXrayRelease(node)
  const view = useXrayVersionInstall({ actor: admin?.id ?? null, canInstall: canManage && supported, selection,
    scope: { nodeUuid, base: '/api/node-registry/nodes/' + encodeURIComponent(nodeUuid) + '/xray' } })
  const choice = xrayChoice(view, selection)
  const versions = versionOptions(catalog.value, row => supported && (!view.evidence?.current || view.evidence.version !== row.version))
  return <CoreVersionSelection status={catalog.status} nightly={catalog.value?.channels.nightly} versions={versions} selected={selected} select={select}
    configuration={xrayConfiguration(view)} configurationHref={canManage && supported ? configurationHref : undefined}
    evidence={view.evidence} installStatus={xrayStatus(view)} busy={view.busy} canInstall={canManage}
    install={choice && supported ? () => view.install(choice) : null}
    refresh={() => { void catalog.refresh(); void view.refresh() }} />
}

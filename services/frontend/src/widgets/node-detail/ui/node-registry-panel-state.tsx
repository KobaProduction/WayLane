import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { validNodeDetailTab, validRegistrationFilter, type NodeRegistration } from '@/entities/node'
import { $fetch } from '@/shared/api/http'
import { useAdmin, hasPermission } from '@/entities/administrator'
import type { TLSPresetSummary } from '@/features/manage-node-tls'
import type { useNodeXrayRuntime } from '../model/use-node-xray-runtime'
import type { UnresolvedNodeAssignment } from './node-blazecore-panel'

export type RegistryPanelTab = ReturnType<typeof validNodeDetailTab>
export type RegistryReturnStatus = ReturnType<typeof validRegistrationFilter>
export type RegistryXray = ReturnType<typeof useNodeXrayRuntime>
export type RegistryAdmin = ReturnType<typeof useAdmin>['admin']

export function nodeRegistryAccess(admin: RegistryAdmin) {
  return {
    canRead: hasPermission(admin, 'nodes', 'read'),
    canReadWss: hasPermission(admin, 'nodes', 'stats'),
    canReadEvents: hasPermission(admin, 'nodes', 'logs'),
    canApprove: hasPermission(admin, 'nodes', 'update'),
    canManageXray: hasPermission(admin, 'nodes', 'update_core'),
    canBindTLS: hasPermission(admin, 'cores', 'update'),
  }
}

export type NodeRegistryAccess = ReturnType<typeof nodeRegistryAccess>

type Refresh = () => Promise<void>
type Translate = ReturnType<typeof useTranslation>['t']

type NodeDecision = 'approve' | 'revoke'

async function sendNodeDecision(uuid: string, operation: NodeDecision, setLoading: (loading: boolean) => void, refresh: Refresh, t: Translate) {
  setLoading(true)
  try {
    await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/' + operation, { method: 'POST' })
    await refresh()
    toast.success(t(operation === 'approve' ? 'nodes.details.approved' : 'nodes.details.revoked'))
  } catch {
    toast.error(t('nodes.details.registrationFailed'))
  } finally {
    setLoading(false)
  }
}

export function useNodeDecision(canApprove: boolean, refresh: Refresh) {
  const { t } = useTranslation()
  const [loading, setLoading] = useState(false)
  const decide = async (uuid: string, operation: NodeDecision) => {
    if (!canApprove) return
    await sendNodeDecision(uuid, operation, setLoading, refresh, t)
  }
  return { loading, decide }
}

export type NodeRegistrationActions = ReturnType<typeof useNodeDecision>

function withoutNameEditor(previous: Record<string, string>, uuid: string) {
  const next = { ...previous }
  delete next[uuid]
  return next
}

type NameActions = { setRenameBusy: (uuid: string | null) => void; clearNameEditor: (uuid: string) => void; refresh: Refresh }

async function submitNodeName(uuid: string, name: string, actions: NameActions, t: Translate) {
  const { setRenameBusy, clearNameEditor, refresh } = actions
  setRenameBusy(uuid)
  try {
    await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid), { method: 'PATCH', body: { display_name: name } })
    clearNameEditor(uuid)
    await refresh()
    toast.success(t('nodes.details.nameSaved'))
  } catch {
    toast.error(t('nodes.details.nameFailed'))
  } finally {
    setRenameBusy(null)
  }
}

export function useNodeRenaming(canApprove: boolean, refresh: Refresh) {
  const { t } = useTranslation()
  const [nameEditors, setNameEditors] = useState<Record<string, string>>({})
  const [renameBusy, setRenameBusy] = useState<string | null>(null)
  const setNameEditor = (uuid: string, name: string) => setNameEditors(prev => ({ ...prev, [uuid]: name }))
  const clearNameEditor = (uuid: string) => setNameEditors(prev => withoutNameEditor(prev, uuid))
  const renameNode = async (uuid: string) => {
    if (!canApprove || renameBusy) return
    const name = nameEditors[uuid]?.trim()
    if (!name || name.length > 128) {
      toast.error(t('nodes.details.invalidName'))
      return
    }
    await submitNodeName(uuid, name, { setRenameBusy, clearNameEditor, refresh }, t)
  }
  return { nameEditors, renameBusy, setNameEditor, clearNameEditor, renameNode }
}

export type NodeRenaming = ReturnType<typeof useNodeRenaming>

export function useUnresolvedNodeAssignments() {
  const [unresolvedProfiles, setUnresolvedProfiles] = useState<Record<string, UnresolvedNodeAssignment>>({})
  const setUnresolved = (uuid: string, next: UnresolvedNodeAssignment | undefined) => {
    setUnresolvedProfiles(previous => {
      const updated = { ...previous }
      if (next) updated[uuid] = next
      else delete updated[uuid]
      return updated
    })
  }
  return { unresolvedProfiles, setUnresolved }
}

export type UnresolvedNodeAssignments = ReturnType<typeof useUnresolvedNodeAssignments>

export function isRegistryXrayTab(tab: RegistryPanelTab): tab is 'xray' | 'tls' {
  return tab === 'xray' || tab === 'tls'
}

function loadXraySection(uuid: string, tab: RegistryPanelTab, canManageXray: boolean, node: NodeRegistration, xray: RegistryXray) {
  if (!isRegistryXrayTab(tab) || !canManageXray || !node.capabilities?.includes('xray.protobuf.binary')) {
    xray.setXrayTarget(null)
    return
  }
  xray.setXrayTarget(uuid)
  void xray.readXray(uuid)
  if (tab === 'xray') {
    void xray.readXrayInbounds(uuid)
    void xray.readManagedInbounds(uuid)
    void xray.readEditorCores()
    void xray.readXrayUsage(uuid)
  }
  if (tab === 'tls') {
    void xray.refreshTLSBindings(uuid)
    void $fetch<TLSPresetSummary[]>('/api/tls-presets').then(xray.setTlsPresetChoices).catch(() => xray.setTlsPresetChoices([]))
  }
}

type ActiveRegistrySection = {
  detailNodeUuid: string
  detailTab: RegistryPanelTab
  canManageXray: boolean
  currentNode?: NodeRegistration
  xray: RegistryXray
}

export function useOpenedRegistrySection({ detailNodeUuid, detailTab, canManageXray, currentNode, xray }: ActiveRegistrySection) {
  // Load only the currently opened Node section; no prefetch or additional watcher.
  useEffect(() => {
    if (!detailNodeUuid || currentNode?.status !== 'approved') {
      xray.setXrayTarget(null)
      return
    }
    loadXraySection(detailNodeUuid, detailTab, canManageXray, currentNode, xray)
  }, [detailNodeUuid, detailTab, currentNode?.node_uuid, currentNode?.status, canManageXray])
}

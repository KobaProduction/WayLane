import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { NODE_STATUS_REFRESH_MS, validNodeDetailTab, validRegistrationFilter, type NodeRegistration, type NodeWssObservation, type NodeWssSummary } from '@/entities/node'
import { $fetch } from '@/shared/api/http'
import { useAdmin, hasPermission } from '@/entities/administrator'
import type { TLSPresetSummary } from '@/features/manage-node-tls'
import type { useNodeLifecycle } from '../model/use-node-lifecycle'
import type { useNodeXrayRuntime } from '../model/use-node-xray-runtime'
import type { UnresolvedNodeAssignment } from './node-blazecore-panel'

export type RegistryPanelTab = ReturnType<typeof validNodeDetailTab>
export type RegistryReturnStatus = ReturnType<typeof validRegistrationFilter>
export type RegistryLifecycle = ReturnType<typeof useNodeLifecycle>
export type RegistryXray = ReturnType<typeof useNodeXrayRuntime>
export type RegistryAdmin = ReturnType<typeof useAdmin>['admin']

export function nodeRegistryAccess(admin: RegistryAdmin) {
  return {
    canRead: hasPermission(admin, 'nodes', 'read'),
    canReadWss: hasPermission(admin, 'nodes', 'stats'),
    canReadEvents: hasPermission(admin, 'nodes', 'logs'),
    canApprove: hasPermission(admin, 'nodes', 'update'),
    canReconnect: hasPermission(admin, 'nodes', 'reconnect'),
    canManageXray: hasPermission(admin, 'nodes', 'update_core'),
    canBindTLS: hasPermission(admin, 'cores', 'update'),
  }
}

export type NodeRegistryAccess = ReturnType<typeof nodeRegistryAccess>

type NodeListSetters = {
  setEntries: (nodes: NodeRegistration[]) => void
  setError: (error: string) => void
  setObservations: (observations: NodeWssObservation[] | null) => void
  setWssCheckedAt: (timestamp: number | null) => void
  setInitialLoaded: (loaded: boolean) => void
}

async function refreshWssObservation({ setObservations, setWssCheckedAt }: NodeListSetters, isCurrent: () => boolean) {
  try {
    const latest = await $fetch<NodeWssSummary>('/api/node-registry/analytics/summary')
    if (!isCurrent()) return
    setObservations(latest.nodes)
    setWssCheckedAt(Date.now())
  } catch {
    // Read-only WSS analytics is optional; unknown is not disconnected.
  }
}

async function refreshNodeListing(canReadWss: boolean, setters: NodeListSetters, isCurrent: () => boolean) {
  const { setEntries, setError, setObservations, setWssCheckedAt, setInitialLoaded } = setters
  try {
    const result = await $fetch<{ nodes: NodeRegistration[] }>('/api/node-registry/nodes')
    if (!isCurrent()) return
    setEntries(result.nodes)
    setError('')
    setObservations(null)
    setWssCheckedAt(null)
    if (canReadWss) await refreshWssObservation(setters, isCurrent)
  } catch (error) {
    if (isCurrent()) setError(error instanceof Error ? error.message : 'Не удалось загрузить узлы')
  } finally {
    if (isCurrent()) setInitialLoaded(true)
  }
}

export function useRegistryListing(canReadWss: boolean) {
  const [entries, setEntries] = useState<NodeRegistration[]>([])
  const [initialLoaded, setInitialLoaded] = useState(false)
  const [error, setError] = useState('')
  const [observations, setObservations] = useState<NodeWssObservation[] | null>(null)
  const [wssCheckedAt, setWssCheckedAt] = useState<number | null>(null)
  const generation = useRef(0)
  const refresh = () => {
    const id = ++generation.current
    return refreshNodeListing(canReadWss, { setEntries, setError, setObservations, setWssCheckedAt, setInitialLoaded }, () => generation.current === id)
  }

  return { entries, initialLoaded, error, observations, wssCheckedAt, refresh }
}

type Refresh = () => Promise<void>

export function useRefreshRegistryListing(canRead: boolean, canReadWss: boolean, refresh: Refresh) {
  useEffect(() => {
    if (!canRead) return
    void refresh()
    const refreshOnRegistration = () => { void refresh() }
    window.addEventListener('waylane:nodes-refresh', refreshOnRegistration)
    const interval = window.setInterval(() => {
      if (canReadWss && document.visibilityState === 'visible') void refresh()
    }, NODE_STATUS_REFRESH_MS)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('waylane:nodes-refresh', refreshOnRegistration)
    }
  }, [canRead, canReadWss])
}

type NodeDecision = 'approve' | 'revoke'

async function sendNodeDecision(uuid: string, operation: NodeDecision, setLoading: (loading: boolean) => void, refresh: Refresh) {
  setLoading(true)
  try {
    await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/' + operation, { method: 'POST' })
    await refresh()
    toast.success(operation === 'approve' ? 'Нода подтверждена' : 'Нода отозвана')
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Не удалось изменить статус ноды')
  } finally {
    setLoading(false)
  }
}

export function useNodeDecision(canApprove: boolean, refresh: Refresh) {
  const [loading, setLoading] = useState(false)
  const decide = async (uuid: string, operation: NodeDecision) => {
    if (!canApprove) return
    await sendNodeDecision(uuid, operation, setLoading, refresh)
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

async function submitNodeName(uuid: string, name: string, actions: NameActions) {
  const { setRenameBusy, clearNameEditor, refresh } = actions
  setRenameBusy(uuid)
  try {
    await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid), { method: 'PATCH', body: { display_name: name } })
    clearNameEditor(uuid)
    await refresh()
    toast.success('Название Node сохранено')
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Не удалось изменить название Node')
  } finally {
    setRenameBusy(null)
  }
}

export function useNodeRenaming(canApprove: boolean, refresh: Refresh) {
  const [nameEditors, setNameEditors] = useState<Record<string, string>>({})
  const [renameBusy, setRenameBusy] = useState<string | null>(null)
  const setNameEditor = (uuid: string, name: string) => setNameEditors(prev => ({ ...prev, [uuid]: name }))
  const clearNameEditor = (uuid: string) => setNameEditors(prev => withoutNameEditor(prev, uuid))
  const renameNode = async (uuid: string) => {
    if (!canApprove || renameBusy) return
    const name = nameEditors[uuid]?.trim()
    if (!name || name.length > 128) {
      toast.error('Имя ноды должно содержать от 1 до 128 символов')
      return
    }
    await submitNodeName(uuid, name, { setRenameBusy, clearNameEditor, refresh })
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

export function isRegistryOperationTab(tab: RegistryPanelTab): tab is 'operations' | 'registry' {
  return tab === 'operations' || tab === 'registry'
}

export function isRegistryXrayTab(tab: RegistryPanelTab): tab is 'xray' | 'tls' {
  return tab === 'xray' || tab === 'tls'
}

function loadReleaseSection(uuid: string, tab: RegistryPanelTab, lifecycle: RegistryLifecycle) {
  if (!isRegistryOperationTab(tab)) {
    lifecycle.setReleaseTarget(null)
    return
  }
  lifecycle.setReleaseTarget(uuid)
  if (tab === 'operations') void lifecycle.loadNodeLifecycle(uuid)
  void lifecycle.loadNodeRegistries(uuid)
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
  lifecycle: RegistryLifecycle
  xray: RegistryXray
}

export function useOpenedRegistrySection({ detailNodeUuid, detailTab, canManageXray, currentNode, lifecycle, xray }: ActiveRegistrySection) {
  useEffect(() => {
    lifecycle.setRegistryDraft({ repository: '', username: '', password: '' })
    lifecycle.setRegistryConfirmation(null)
    lifecycle.setReleaseConfirmation(null)
  }, [detailNodeUuid, detailTab])

  // Load only the currently opened Node section; no prefetch or additional watcher.
  useEffect(() => {
    if (!detailNodeUuid || currentNode?.status !== 'approved') {
      lifecycle.setReleaseTarget(null)
      xray.setXrayTarget(null)
      return
    }
    loadReleaseSection(detailNodeUuid, detailTab, lifecycle)
    loadXraySection(detailNodeUuid, detailTab, canManageXray, currentNode, xray)
  }, [detailNodeUuid, detailTab, currentNode?.node_uuid, currentNode?.status, canManageXray])
}

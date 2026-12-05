import { useEffect, useState } from 'react'
import { validRegistrationFilter } from './node-registry-overview'
import type { NodeRegistration, NodeWssObservation, NodeWssSummary } from './node-registry-types'
import { observedWssPresence } from './node-wss-presence'
import { NodeReleaseStatus, type NodeReleaseOperation } from './node-release-status'
import { NodeRegistryCredentials, type NodeRegistryProfile, type RegistryDraft } from './node-registry-credentials'
import { NodeTLSBindings, type AgentTLSBinding, type TLSPresetSummary } from './node-tls-bindings'
import { NodeCoreInventory } from './node-core-inventory'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'
import { NodeBlazeCorePanel } from './node-blazecore-panel'
import { NodeXrayUsage, type XrayUsageState } from './node-xray-usage'
import { NodeXrayRuntimeControls, type XrayCommand } from './node-xray-runtime-controls'
import { NodeXrayCoreAssignment } from './node-xray-core-assignment'
import { NodeXrayApplyStatus } from './node-xray-apply-status'
import { NodeControlEvents } from './node-control-events'
import { NodeXrayClientManagement } from './node-xray-client-management'
import type { XrayInboundInfo, XrayStatus, EditorCoreOption } from './node-xray-types'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { NODE_PRIMARY_TABS, primaryNodeTab, validNodeDetailTab } from './node-detail-tabs'
import { $fetch } from '@/service/http'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { toast } from 'sonner'
import { OFFICIAL_NODE_REPOSITORY, approvedNodeReleaseImage, withNodeReleaseRepository } from './node-release-image'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'

/** Autonomous WayLane Node registration and supported core controls. */
export default function NodeDiscoveryPanel({ detailNodeUuid }: { detailNodeUuid: string }) {
  const { admin } = useAdmin()
  const [searchParams] = useSearchParams()
  const detailTab = validNodeDetailTab(searchParams.get('tab'))
  const returnStatus = validRegistrationFilter(searchParams.get('returnStatus'))
  const { t } = useTranslation()
  const canRead = hasPermission(admin, 'nodes', 'read')
  const canReadWss = hasPermission(admin, 'nodes', 'stats')
  const canReadEvents = hasPermission(admin, 'nodes', 'logs')
  const canApprove = hasPermission(admin, 'nodes', 'update')
  const [entries, setEntries] = useState<NodeRegistration[]>([])
  const currentNode = entries.find(node => node.node_uuid === detailNodeUuid)
  const returnUrl = returnStatus === 'all' ? '/nodes' : `/nodes?status=${returnStatus}`
  const [nameEditors, setNameEditors] = useState<Record<string, string>>({})
  const [releaseTarget, setReleaseTarget] = useState<string | null>(null)
  const [releaseTargets, setReleaseTargets] = useState<Record<string, string>>({})
  const [registryProfiles, setRegistryProfiles] = useState<Record<string, NodeRegistryProfile[]>>({})
  const [registryDraft, setRegistryDraft] = useState<RegistryDraft>({ repository: '', username: '', password: '' })
  const [registryBusy, setRegistryBusy] = useState(false)
  const [releaseStates, setReleaseStates] = useState<Record<string, NodeReleaseOperation>>({})
  const [releaseBusy, setReleaseBusy] = useState(false)
  const [releaseConfirmation, setReleaseConfirmation] = useState<{ uuid: string; action: 'update' | 'reconnect'; image: string; generation: number } | null>(null)
  const [registryConfirmation, setRegistryConfirmation] = useState<{ uuid: string; repository: string } | null>(null)
  const [renameBusy, setRenameBusy] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [initialLoaded, setInitialLoaded] = useState(false)
  const [error, setError] = useState('')
  const [observations, setObservations] = useState<NodeWssObservation[] | null>(null)
  const [wssCheckedAt, setWssCheckedAt] = useState<number | null>(null)
  const canManageXray = hasPermission(admin, 'nodes', 'update_core')
  const canBindTLS = hasPermission(admin, 'cores', 'update')
  const [xrayTarget, setXrayTarget] = useState<string | null>(null)
  const [xrayStates, setXrayStates] = useState<Record<string, XrayStatus>>({})
  const [xrayUsageStates, setXrayUsageStates] = useState<Record<string, XrayUsageState>>({})
  const [xrayVersion, setXrayVersion] = useState('26.10.21')
  const [xrayRegion, setXrayRegion] = useState('')
  const [xrayConfig, setXrayConfig] = useState('')
  const [xrayBusy, setXrayBusy] = useState(false)
  const [xrayInboundTag, setXrayInboundTag] = useState('waylane-socks5-qa')
  const [xrayInboundStates, setXrayInboundStates] = useState<Record<string, XrayInboundInfo[]>>({})
  const [managedInboundStates, setManagedInboundStates] = useState<Record<string, string[]>>({})
  const [xrayUsersJSON, setXrayUsersJSON] = useState('')
  const [editorCoreIds, setEditorCoreIds] = useState<Record<string, string>>({})
  const [editorCores, setEditorCores] = useState<EditorCoreOption[]>([])
  const [tlsPresetId, setTlsPresetId] = useState('')
  const [tlsInboundTag, setTlsInboundTag] = useState('')
  const [agentTLSBindings, setAgentTLSBindings] = useState<Record<string, AgentTLSBinding[]>>({})
  const [tlsPresetChoices, setTlsPresetChoices] = useState<TLSPresetSummary[]>([])




  const loadNodeLifecycle = async (uuid: string) => {
    try {
      const state = await $fetch<NodeReleaseOperation>(
        '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/operation')
      setReleaseStates(previous => ({ ...previous, [uuid]: state }))
    } catch (error) {
      setReleaseStates(previous => { const next = { ...previous }; delete next[uuid]; return next })
      toast.error(error instanceof Error ? error.message : 'Не удалось получить операцию Node')
    }
  }

  const requestNodeLifecycle = async (uuid: string, action: 'update' | 'reconnect') => {
    if (!canApprove || releaseBusy || !releaseStates[uuid] || ['pending', 'queued', 'running'].includes(releaseStates[uuid].status)) return
    const image = releaseTargets[uuid]?.trim() ?? ''
    if (action === 'update' && (!registryProfiles[uuid] || !approvedNodeReleaseImage(image,
      registryProfiles[uuid].map(profile => profile.repository)))) {
      toast.error('Укажите точный digest образа из разрешённого GHCR или собственного Registry')
      return
    }
    setReleaseConfirmation({ uuid, action, image, generation: releaseStates[uuid]?.generation ?? 0 })
  }

  const confirmNodeLifecycle = async () => {
    if (!releaseConfirmation || !canApprove || releaseBusy) return
    const { uuid, action, image, generation } = releaseConfirmation
    setReleaseConfirmation(null)
    setReleaseBusy(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/operation', {
        method: 'POST',
        body: {
          action,
          expected_generation: generation,
          ...(action === 'update' ? { image } : {}),
        },
      })
      toast.success(action === 'update' ? 'Обновление Node поставлено в очередь Agent' : 'Переподключение WSS запрошено')
      await loadNodeLifecycle(uuid)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось запустить жизненный цикл Node')
      await loadNodeLifecycle(uuid)
    } finally { setReleaseBusy(false) }
  }

  const loadNodeRegistries = async (uuid: string) => {
    try {
      const result = await $fetch<{ registries: NodeRegistryProfile[]; default_repository: string }>(
        '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/registries')
      setRegistryProfiles(previous => ({ ...previous, [uuid]: result.registries }))
      setReleaseTargets(previous => previous[uuid] ? previous : {
        ...previous, [uuid]: withNodeReleaseRepository(result.default_repository),
      })
    } catch (error) {
      setRegistryProfiles(previous => { const next = { ...previous }; delete next[uuid]; return next })
      toast.error(error instanceof Error ? error.message : 'Не удалось загрузить Registry этой Node')
    }
  }

  const saveNodeRegistry = async (uuid: string, draft: RegistryDraft) => {
    if (!canApprove || registryBusy || !registryProfiles[uuid] || !draft.repository.trim()) return false
    if (draft.repository.trim() === OFFICIAL_NODE_REPOSITORY) {
      toast.error('Общий доступ GHCR настраивается в разделе «Реестры образов»')
      return false
    }
    setRegistryBusy(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/registries', {
        method: 'PUT', body: {
          repository: draft.repository.trim(), username: draft.username.trim(),
          ...(draft.password ? { password: draft.password } : {}),
        },
      })
      setRegistryDraft({ repository: '', username: '', password: '' })
      await loadNodeRegistries(uuid)
      toast.success('Registry сохранён для выбранной Node')
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось сохранить Registry')
      return false
    } finally { setRegistryBusy(false) }
  }

  const setDefaultNodeRegistry = async (uuid: string, repository: string) => {
    if (!canApprove || registryBusy) return
    setRegistryBusy(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/registries/default', {
        method: 'PUT', body: { repository },
      })
      setReleaseTargets(previous => ({ ...previous, [uuid]: withNodeReleaseRepository(repository) }))
      await loadNodeRegistries(uuid)
      toast.success('Registry выбран по умолчанию для этой Node')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось выбрать основной Registry')
    } finally { setRegistryBusy(false) }
  }

  const deleteNodeRegistry = async (uuid: string, repository: string) => {
    if (!canApprove || registryBusy) return
    setRegistryConfirmation({ uuid, repository })
  }

  const confirmRegistryDelete = async () => {
    if (!canApprove || registryBusy || !registryConfirmation) return
    const { uuid, repository } = registryConfirmation
    setRegistryConfirmation(null)
    setRegistryBusy(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/registries', {
        method: 'DELETE', body: { repository },
      })
      await loadNodeRegistries(uuid)
      setReleaseTargets(previous => (previous[uuid] ?? '').startsWith(repository + '@sha256:')
        ? { ...previous, [uuid]: withNodeReleaseRepository(OFFICIAL_NODE_REPOSITORY) } : previous)
      toast.success('Настройки Registry удалены для этой Node')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось удалить Registry')
    } finally { setRegistryBusy(false) }
  }

  const refresh = async () => {
    try {
      const result = await $fetch<{ nodes: NodeRegistration[] }>('/api/node-registry/nodes')
      setEntries(result.nodes)
      setError('')
      setObservations(null)
      setWssCheckedAt(null)
      if (canReadWss) {
        try {
          const latest = await $fetch<NodeWssSummary>('/api/node-registry/analytics/summary')
          setObservations(latest.nodes)
          setWssCheckedAt(Date.now())
        } catch { /* Read-only WSS analytics is optional; unknown is not disconnected. */ }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось загрузить узлы')
    } finally {
      setInitialLoaded(true)
    }
  }

  useEffect(() => {
    if (!canRead) return
    void refresh()
    const refreshOnRegistration = () => { void refresh() }
    window.addEventListener('waylane:nodes-refresh', refreshOnRegistration)
    return () => window.removeEventListener('waylane:nodes-refresh', refreshOnRegistration)
  }, [canRead])

  const decide = async (uuid: string, operation: 'approve' | 'revoke') => {
    if (!canApprove) return
    setLoading(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/' + operation, { method: 'POST' })
      await refresh()
      toast.success(operation === 'approve' ? 'Нода подтверждена' : 'Нода отозвана')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось изменить статус ноды')
    } finally { setLoading(false) }
  }


  const renameNode = async (uuid: string) => {
    if (!canApprove || renameBusy) return
    const name = nameEditors[uuid]?.trim()
    if (!name || name.length > 128) {
      toast.error('Имя ноды должно содержать от 1 до 128 символов')
      return
    }
    setRenameBusy(uuid)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid), {
        method: 'PATCH', body: { display_name: name },
      })
      setNameEditors(prev => { const next = { ...prev }; delete next[uuid]; return next })
      await refresh()
      toast.success('Название Node сохранено')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось изменить название Node')
    } finally { setRenameBusy(null) }
  }

  const readXray = async (uuid: string) => {
    try {
      const state = await $fetch<XrayStatus>('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray')
      setXrayStates(prev => ({ ...prev, [uuid]: state }))
      setEditorCoreIds(prev => prev[uuid] ? prev : {
        ...prev, [uuid]: state.source_core_id ? String(state.source_core_id) : '',
      })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось получить статус Xray')
    }
  }

  const readXrayInbounds = async (uuid: string) => {
    try {
      const response = await $fetch<{ inbounds: XrayInboundInfo[] }>(
        '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray/inbounds')
      setXrayInboundStates(previous => ({ ...previous, [uuid]: response.inbounds }))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось прочитать Xray inbounds')
    }
  }

  const readXrayUsage = async (uuid: string) => {
    try {
      const values = await $fetch<XrayUsageState>(
        '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray/usage')
      setXrayUsageStates(previous => ({ ...previous, [uuid]: values }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось загрузить счётчики Xray')
    }
  }

  const readManagedInbounds = async (uuid: string) => {
    setManagedInboundStates(previous => {
      const next = { ...previous }
      delete next[uuid]
      return next
    })
    try {
      const response = await $fetch<{ inbound_tags: string[] }>(
        '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray/managed-inbounds')
      setManagedInboundStates(previous => ({ ...previous, [uuid]: response.inbound_tags }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось загрузить управление подписками')
    }
  }

  const changeManagedInbound = async (uuid: string, tag: string, enabled: boolean) => {
    if (!canManageXray) return
    const generation = xrayStates[uuid]?.generation
    if (!generation) {
      toast.error('Обновите состояние Xray перед изменением доступа')
      return
    }
    setXrayBusy(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) +
        '/xray/managed-inbounds/' + encodeURIComponent(tag), {
        method: enabled ? 'PUT' : 'DELETE',
        ...(enabled ? { body: { expected_generation: generation } }
          : { query: { expected_generation: generation } }),
      })
      toast.success('Изменение синхронизации подписок поставлено в очередь Node')
      await Promise.all([readManagedInbounds(uuid), readXray(uuid), readXrayInbounds(uuid)])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось настроить автоматическую синхронизацию')
    } finally { setXrayBusy(false) }
  }

  const refreshTLSBindings = async (uuid: string) => {
    try {
      const response = await $fetch<{ bindings: AgentTLSBinding[] }>(
        '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray/tls')
      setAgentTLSBindings(previous => ({ ...previous, [uuid]: response.bindings }))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось получить TLS-привязки')
    }
  }

  const readEditorCores = async () => {
    try {
      const list = await $fetch<{ cores: EditorCoreOption[] }>('/api/cores/simple?all=true')
      setEditorCores(list.cores.filter(core => core.type === 'xray'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось загрузить профили Xray из Core Editor')
    }
  }

  const applyEditorCore = async (uuid: string) => {
    if (!canManageXray) return
    const coreId = Number(editorCoreIds[uuid] ?? '')
    if (!Number.isSafeInteger(coreId) || coreId < 1) {
      toast.error('Сначала выберите сохранённый профиль Xray')
      return
    }
    setXrayBusy(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray/from-core', {
        method: 'PUT', body: {
          core_id: coreId,
          expected_generation: xrayStates[uuid]?.generation ?? 0,
        },
      })
      toast.success('Применение Xray Core поставлено в очередь Node. Подтверждение применения проверьте в статусе Xray.')
      await readXray(uuid)
      await readXrayInbounds(uuid)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось применить профиль Xray')
    } finally { setXrayBusy(false) }
  }

  const synchronizeEditorRouting = async (uuid: string) => {
    const generation = xrayStates[uuid]?.generation
    const coreId = Number(editorCoreIds[uuid] ?? '')
    if (!generation || !Number.isSafeInteger(coreId) || coreId < 1) {
      toast.error('Укажите существующий Core ID и обновите состояние Agent')
      return
    }
    setXrayBusy(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) +
        '/xray/routing/from-core', {
        method: 'PUT', body: { core_id: coreId, expected_generation: generation },
      })
      toast.success('Маршрутизация сохранённого Core Editor поставлена в очередь Xray')
      await readXray(uuid)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Маршрутизация не синхронизирована')
    } finally { setXrayBusy(false) }
  }

  const bindExistingTLS = async (uuid: string) => {
    const generation = xrayStates[uuid]?.generation
    if (!generation || !tlsPresetId || !tlsInboundTag.trim()) {
      toast.error('Выберите TLS-пресет и inbound, обновите статус Xray')
      return
    }
    setXrayBusy(true)
    try {
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) +
        '/xray/tls/' + encodeURIComponent(tlsInboundTag.trim()), {
        method: 'PUT', body: { preset_id: tlsPresetId, expected_generation: generation },
      })
      toast.success('TLS-пресет привязан, обновление Xray поставлено в очередь. Проверьте поколение применения.')
      await readXray(uuid)
      await refreshTLSBindings(uuid)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'TLS-привязка не выполнена')
    } finally { setXrayBusy(false) }
  }

  const demoXray = () => {
    // Generated only when requested. Never commit a reusable proxy password.
    const random = crypto.getRandomValues(new Uint8Array(24))
    const password = Array.from(random, value => value.toString(16).padStart(2, '0')).join('')
    setXrayConfig(JSON.stringify({
      log: { loglevel: 'warning' },
      inbounds: [{ tag: 'waylane-socks-qa', listen: '127.0.0.1', port: 18443,
        protocol: 'socks', settings: { auth: 'password', accounts: [{ user: 'waylane-qa', pass: password }], udp: false } }],
      outbounds: [{ tag: 'direct', protocol: 'freedom' }],
    }, null, 2))
  }

  const changeXray = async (uuid: string, action: XrayCommand) => {
    if (!canManageXray) return
    setXrayBusy(true)
    try {
      const payload: { action: string; image_version: string; region: string | null; config?: Record<string, unknown>; expected_generation?: number } = {
        action, image_version: xrayVersion.trim(), region: xrayRegion.trim() || null,
      }
      if (action === 'reconfigure') {
        const generation = xrayStates[uuid]?.generation
        if (!generation) throw new Error('Сначала обновите статус Xray')
        payload.expected_generation = generation
      }
      if (action === 'deploy' || action === 'update' || action === 'reconfigure') {
        if (xrayConfig.trim()) {
          const parsed: unknown = JSON.parse(xrayConfig)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Требуется объект JSON')
          payload.config = parsed as Record<string, unknown>
        }
      }
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/xray', {
        method: 'PUT', body: payload,
      })
      toast.success('Операция Xray поставлена в очередь. Результат будет доступен после подтверждения Node.')
      await readXray(uuid)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось отправить команду Xray')
    } finally { setXrayBusy(false) }
  }

  const synchronizeInboundUsers = async (uuid: string) => {
    if (!canManageXray) return
    setXrayBusy(true)
    try {
      const expectedGeneration = xrayStates[uuid]?.generation
      if (!expectedGeneration) throw new Error('Сначала обновите статус Xray')
      const users: unknown = JSON.parse(xrayUsersJSON)
      if (!Array.isArray(users) || users.some(user => !user || typeof user !== 'object' || Array.isArray(user))) {
        throw new Error('Нужен JSON-массив пользователей')
      }
      if (!xrayInboundTag.trim()) throw new Error('Укажите tag inbound')
      await $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) +
        '/xray/inbounds/' + encodeURIComponent(xrayInboundTag.trim()) + '/users', {
        method: 'PUT', body: { expected_generation: expectedGeneration, users },
      })
      toast.success('Синхронизация клиентов Xray поставлена в очередь. Проверьте применение на Node.')
      await readXray(uuid)
      await readXrayInbounds(uuid)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Ошибка синхронизации пользователей Xray')
    } finally { setXrayBusy(false) }
  }

  // Credentials and confirmation drafts belong to one selected server.
  useEffect(() => {
    setRegistryDraft({ repository: '', username: '', password: '' })
    setRegistryConfirmation(null)
    setReleaseConfirmation(null)
  }, [detailNodeUuid, detailTab])

  // Load only the currently opened Node section; do not prefetch other Nodes or start a new watcher.
  useEffect(() => {
    if (!detailNodeUuid || currentNode?.status !== 'approved') {
      setReleaseTarget(null)
      setXrayTarget(null)
      return
    }
    if (detailTab === 'operations' || detailTab === 'registry') {
      setReleaseTarget(detailNodeUuid)
      if (detailTab === 'operations') void loadNodeLifecycle(detailNodeUuid)
      void loadNodeRegistries(detailNodeUuid)
    } else {
      setReleaseTarget(null)
    }
    if ((detailTab === 'xray' || detailTab === 'tls') &&
        currentNode.capabilities?.includes('xray.protobuf.binary') && canManageXray) {
      setXrayTarget(detailNodeUuid)
      void readXray(detailNodeUuid)
      if (detailTab === 'xray') {
        void readXrayInbounds(detailNodeUuid)
        void readManagedInbounds(detailNodeUuid)
        void readEditorCores()
        void readXrayUsage(detailNodeUuid)
      }
      if (detailTab === 'tls') {
        void refreshTLSBindings(detailNodeUuid)
        void $fetch<TLSPresetSummary[]>('/api/tls-presets').then(setTlsPresetChoices).catch(() => setTlsPresetChoices([]))
      }
    } else {
      setXrayTarget(null)
    }
  }, [detailNodeUuid, detailTab, currentNode?.node_uuid, currentNode?.status, canManageXray])

  if (!canRead) return <p role="alert" className="px-4 py-6 text-sm text-muted-foreground">{t('nodes.details.noAccess', { defaultValue: 'Недостаточно прав для просмотра Node.' })}</p>

  return (
    <Card className="mx-4 my-3 min-w-0 border-0 shadow-none sm:mx-6 sm:my-4">
      <CardHeader className="space-y-3 px-0 pb-3 pt-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <Link to={returnUrl} className="text-sm text-primary underline underline-offset-4">{t('nodes.details.back', { defaultValue: 'К списку узлов' })}</Link>
            <h1 className="break-words text-xl font-semibold tracking-tight sm:text-2xl">{currentNode?.display_name ?? t('nodes.details.title', { defaultValue: 'Узел' })}</h1>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
            {t('nodes.xrayClients.nodeRefresh', { defaultValue: 'Обновить данные Node' })}
          </Button>
        </div>
        <nav aria-label={t('nodes.details.tabsTitle', { defaultValue: 'Разделы узла' })} className="flex min-w-0 gap-1 overflow-x-auto border-b pb-2">
          {NODE_PRIMARY_TABS.map(tab => <Link key={tab}
            to={`?tab=${tab}${returnStatus === 'all' ? '' : `&returnStatus=${returnStatus}`}`} aria-current={primaryNodeTab(detailTab) === tab ? 'page' : undefined}
            className={`shrink-0 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring ${primaryNodeTab(detailTab) === tab ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
            {tab === 'operations' ? t('nodes.workspace.settings') : tab === 'cores' ? t('nodes.workspace.cores') : t(`nodes.details.tabs.${tab}`, { defaultValue: tab })}
          </Link>)}
        </nav>
      </CardHeader>
      <CardContent className="space-y-4 px-0">
        {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
        {!initialLoaded && !error && <p role="status" className="text-sm text-muted-foreground">{t('nodes.details.loading', { defaultValue: 'Загрузка данных Node…' })}</p>}
        {initialLoaded && !currentNode && !error && <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          {t('nodes.details.notFound', { defaultValue: 'Node не найдена в реестре.' })}
          <Link to={returnUrl} className="ml-2 text-primary underline">{t('nodes.details.back', { defaultValue: 'К списку узлов' })}</Link>
        </div>}
        <div className="space-y-3">
          {entries.filter(node => node.node_uuid === detailNodeUuid).map(node => (
            <div key={node.node_uuid} className="min-w-0 space-y-4">
              <div className="min-w-0 space-y-3">
                {detailTab === 'overview' && <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={observedWssPresence(node.node_uuid, wssCheckedAt, observations) === 'recent' ? 'green' : 'outline'}>
                      {t('nodes.workspace.connection.' + observedWssPresence(node.node_uuid, wssCheckedAt, observations))}
                    </Badge>
                    {node.status !== 'approved' && <Badge variant={node.status === 'pending' ? 'yellow' : 'red'}>{t('nodes.nodeStatus.' + node.status)}</Badge>}
                    {wssCheckedAt !== null && <span className="text-xs text-muted-foreground">{t('nodes.workspace.checkedAt')}: {new Date(wssCheckedAt).toLocaleTimeString()}</span>}
                  </div>
                  {canApprove && !(node.node_uuid in nameEditors) && <Button size="sm" variant="outline"
                    onClick={() => setNameEditors(prev => ({ ...prev, [node.node_uuid]: node.display_name }))}>{t('nodes.registryOverview.rename')}</Button>}
                </div>}
                {detailTab === 'overview' && canApprove && node.node_uuid in nameEditors && (
                  <div className="flex flex-wrap gap-2">
                    <Input aria-label="Новое название ноды" value={nameEditors[node.node_uuid]}
                      maxLength={128} className="max-w-xs"
                      onChange={event => setNameEditors(prev => ({ ...prev, [node.node_uuid]: event.target.value }))} />
                    <Button size="sm" disabled={renameBusy !== null}
                      onClick={() => void renameNode(node.node_uuid)}>Сохранить имя</Button>
                    <Button size="sm" variant="outline" disabled={renameBusy !== null}
                      onClick={() => setNameEditors(prev => { const next = { ...prev }; delete next[node.node_uuid]; return next })}>
                      Отмена
                    </Button>
                  </div>
                )}

                {detailTab === 'overview' && <section aria-label={t('nodes.workspace.serverInfo')}>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-md border px-3 py-2.5 lg:grid-cols-4">
                    {[
                      [t('nodes.publicAddress'), node.reported_ipv4 ?? node.reported_ipv6 ?? '—'],
                      [t('nodes.workspace.cpu'), node.machine_metrics?.cpu_logical_count ?? '—'],
                      [t('nodes.workspace.memory'), node.machine_metrics ? (node.machine_metrics.memory_total_bytes / 1024 ** 3).toFixed(1) + ' GiB' : '—'],
                      [t('nodes.workspace.load'), node.machine_metrics?.load_1.toFixed(2) ?? '—'],
                    ].map(([label, value]) => <div key={label} className="min-w-0">
                      <dt className="text-xs text-muted-foreground">{label}</dt>
                      <dd className="mt-1 break-all text-sm font-medium tabular-nums">{value}</dd>
                    </div>)}
                  </dl>
                </section>}
                {(detailTab === 'overview' || detailTab === 'cores') && node.status === 'approved' && <NodeCoreInventory key={node.node_uuid} node={node} returnStatus={returnStatus} />}
                {primaryNodeTab(detailTab) === 'cores' && detailTab !== 'cores' && <div className="flex flex-wrap items-center gap-3">
                  <Link className="text-sm text-primary hover:underline" to={'?tab=cores' + (returnStatus === 'all' ? '' : '&returnStatus=' + returnStatus)}>← {t('nodes.workspace.cores')}</Link>
                  <h2 className="text-base font-semibold">{detailTab === 'blazecore' ? 'BlazeCore' : 'Xray'}</h2>
                  {(detailTab === 'xray' || detailTab === 'tls') && <Link className="text-sm text-primary hover:underline" to={'?tab=' + (detailTab === 'tls' ? 'xray' : 'tls') + (returnStatus === 'all' ? '' : '&returnStatus=' + returnStatus)}>{detailTab === 'tls' ? t('nodes.workspace.coreConfiguration') : t('nodes.details.tabs.tls')}</Link>}
                </div>}
                {primaryNodeTab(detailTab) === 'operations' && <div className="flex flex-wrap gap-2 border-b pb-3">
                  {(['operations', 'registry'] as const).map(tab => <Link key={tab} to={'?tab=' + tab + (returnStatus === 'all' ? '' : '&returnStatus=' + returnStatus)}
                    aria-current={tab === detailTab ? 'page' : undefined} className={'rounded-md px-3 py-2 text-sm ' + (tab === detailTab ? 'bg-muted font-medium' : 'text-muted-foreground hover:bg-muted')}>
                    {tab === 'operations' ? t('nodes.workspace.updates') : t('nodes.workspace.imageRegistry')}</Link>)}
                </div>}
                {detailTab !== 'overview' && node.status !== 'approved' && <p role="status" className="text-sm text-muted-foreground">
                  {t('nodes.details.notApproved', { defaultValue: 'Операции доступны после подтверждения Node.' })}
                </p>}
                {(detailTab === 'operations' || detailTab === 'registry') && node.status === 'approved' && !canApprove && <p role="status" className="text-sm text-muted-foreground">
                  {t('nodes.details.noRegistryAccess', { defaultValue: 'Для управления Registry необходимы права изменения Node.' })}
                </p>}
                {(detailTab === 'xray' || detailTab === 'tls') && node.status === 'approved' &&
                  (!canManageXray || !node.capabilities?.includes('xray.protobuf.binary')) && <p role="status" className="text-sm text-muted-foreground">
                    {t('nodes.details.xrayUnavailable', { defaultValue: 'Управление Xray на этой Node недоступно или не разрешено.' })}
                  </p>}

                {(detailTab === 'operations' || detailTab === 'registry') && canApprove && node.status === 'approved' && (
                  <div className="space-y-2 border-t pt-3">
                    {detailTab === 'operations' && <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-semibold">{t('nodes.workspace.updates')}</p>
                      {!node.capabilities?.includes('node.release.v1') && (
                        <span className="text-muted-foreground text-xs">{t('nodes.releaseUnavailable')}</span>
                      )}
                    </div>}
                    {releaseTarget === node.node_uuid && (
                      <div className="space-y-3">
                        {detailTab === 'operations' && <p className="text-muted-foreground text-xs">
                          {t('nodes.workspace.updateWarning')}
                        </p>}
                        {detailTab === 'registry' && <NodeRegistryCredentials
                          key={node.node_uuid}
                          profiles={registryProfiles[node.node_uuid]}
                          draft={registryDraft}
                          setDraft={setRegistryDraft}
                          busy={registryBusy}
                          canUpdate={canApprove}
                          onSave={draft => saveNodeRegistry(node.node_uuid, draft)}
                          onSetDefault={repository => void setDefaultNodeRegistry(node.node_uuid, repository)}
                          onDelete={repository => void deleteNodeRegistry(node.node_uuid, repository)}
                          onRefresh={() => void loadNodeRegistries(node.node_uuid)}
                        />}
                        {detailTab === 'operations' && <>
                        <div className="grid max-w-4xl gap-2 md:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
                        <select aria-label="Registry для обновления Node"
                          className="border-input bg-background min-h-9 w-full rounded-md border px-3 py-1 text-sm"
                          value={(registryProfiles[node.node_uuid] ?? [])
                            .find(profile => (releaseTargets[node.node_uuid] ?? '').startsWith(profile.repository + '@sha256:'))?.repository
                            ?? (registryProfiles[node.node_uuid]?.find(profile => profile.is_default)?.repository ?? '')}
                          disabled={!registryProfiles[node.node_uuid] || releaseBusy}
                          onChange={event => setReleaseTargets(previous => ({ ...previous,
                            [node.node_uuid]: withNodeReleaseRepository(event.target.value),
                          }))}>
                          {!registryProfiles[node.node_uuid] && <option value="">Реестры не загружены</option>}
                          {(registryProfiles[node.node_uuid] ?? []).map(profile => (
                            <option key={profile.repository} value={profile.repository}>
                              {profile.repository === OFFICIAL_NODE_REPOSITORY ? 'GitHub Container Registry (GHCR)' : 'Собственный Registry'} — {profile.repository}
                            </option>
                          ))}
                        </select>
                        <Input aria-label="Новый digest Node" className="font-mono text-xs"
                          placeholder={OFFICIAL_NODE_REPOSITORY + '@sha256:...'}
                          value={releaseTargets[node.node_uuid] ?? ''}
                          onChange={e => setReleaseTargets(prev => ({ ...prev, [node.node_uuid]: e.target.value }))} disabled={releaseBusy || !registryProfiles[node.node_uuid]} />
                        </div>
                        <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Как указать версию образа</summary><p className="py-1">Укажите полный SHA-256 digest из выбранного реестра. Один и тот же тег может иметь разные digest в разных реестрах.</p></details>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" disabled={releaseBusy || !releaseStates[node.node_uuid] || !registryProfiles[node.node_uuid] || !node.capabilities?.includes('node.release.v1') ||
                            ['pending', 'queued', 'running'].includes(releaseStates[node.node_uuid]?.status ?? '')}
                            onClick={() => void requestNodeLifecycle(node.node_uuid, 'update')}>
                            Обновить ПО узла
                          </Button>
                          <Button size="sm" variant="outline"
                            disabled={releaseBusy || !releaseStates[node.node_uuid] || !node.capabilities?.includes('node.reconnect.v1') ||
                              ['pending', 'queued', 'running'].includes(releaseStates[node.node_uuid]?.status ?? '')}
                            onClick={() => void requestNodeLifecycle(node.node_uuid, 'reconnect')}>
                            Переподключить узел
                          </Button>
                          <Button size="sm" variant="ghost"
                            onClick={() => { void loadNodeLifecycle(node.node_uuid); void loadNodeRegistries(node.node_uuid) }}>Обновить состояние</Button>
                        </div>
                        <NodeReleaseStatus operation={releaseStates[node.node_uuid]} />
                        </>}
                      </div>
                    )}
                  </div>
                )}
                {detailTab === 'diagnostics' && <NodeControlEvents key={node.node_uuid} nodeUuid={node.node_uuid} allowed={canReadEvents} />}
                {detailTab === 'diagnostics' && <details className="min-w-0 rounded-md border">
                  <summary className="cursor-pointer px-3 py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">{t('nodes.technicalDetails')}</summary>
                  <div className="border-t">
                    <Table><TableBody>
                      {[
                        ['UUID', node.node_uuid],
                        [t('nodes.workspace.registration'), t('nodes.nodeStatus.' + node.status)],
                        [t('nodes.workspace.registrationMode'), node.connection_mode === 'classic' ? 'Classic' : 'Discovery'],
                        [t('nodes.lastSeen'), node.last_seen_at ? new Date(node.last_seen_at).toLocaleString() : '—'],
                        [t('nodes.workspace.reportedVersion'), node.node_version],
                        ['WSS', t('nodes.workspace.connection.' + observedWssPresence(node.node_uuid, wssCheckedAt, observations))],
                        [t('nodes.workspace.checkedAt'), wssCheckedAt !== null ? new Date(wssCheckedAt).toLocaleString() : '—'],
                        [t('nodes.innerImage'), node.node_image ?? t('nodes.imageUnknown')],
                        [t('nodes.connectionAddress'), node.observed_ip ?? '—'],
                        [t('nodes.publicAddress'), node.reported_ipv4 ?? node.reported_ipv6 ?? '—'],
                        [t('nodes.capabilities'), node.capabilities?.join(', ') || '—'],
                        ['OS', node.machine_metrics ? node.machine_metrics.os + '/' + node.machine_metrics.arch : '—'],
                      ].map(([label, value]) => <TableRow key={label}><TableCell className="w-[32%] py-1.5 text-xs text-muted-foreground">{label}</TableCell><TableCell className="break-all py-1.5 text-xs">{value}</TableCell></TableRow>)}
                    </TableBody></Table>
                  </div>
                </details>}
              </div>
              { (detailTab === 'xray' || detailTab === 'tls') && canManageXray && node.status === 'approved' && (
                <div className="min-w-0 w-full space-y-2 border-t pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => {
                      void readXray(node.node_uuid)
                      if (detailTab === 'xray') {
                        void readXrayInbounds(node.node_uuid)
                        void readManagedInbounds(node.node_uuid)
                        void readXrayUsage(node.node_uuid)
                      }
                      if (detailTab === 'tls') void refreshTLSBindings(node.node_uuid)
                    }} disabled={!node.capabilities?.includes('xray.protobuf.binary')}>Обновить данные Xray</Button>
                    <NodeXrayApplyStatus current={xrayStates[node.node_uuid]} />
                  </div>
                  {xrayTarget === node.node_uuid && (
                    <div className="space-y-2">
                      {detailTab === 'xray' && <div className="space-y-4">
                        <NodeXrayCoreAssignment
                          cores={editorCores}
                          selectedCoreId={editorCoreIds[node.node_uuid] ?? ''}
                          onCoreChange={value => setEditorCoreIds(previous => ({ ...previous, [node.node_uuid]: value }))}
                          current={xrayStates[node.node_uuid]}
                          busy={xrayBusy}
                          onApply={() => void applyEditorCore(node.node_uuid)}
                          onApplyRouting={() => void synchronizeEditorRouting(node.node_uuid)}
                        />
                      </div>}
                      {detailTab === 'tls' && <NodeTLSBindings
                        bindings={agentTLSBindings[node.node_uuid] ?? []}
                        presets={tlsPresetChoices}
                        inboundTag={tlsInboundTag}
                        onInboundTagChange={setTlsInboundTag}
                        selectedPresetId={tlsPresetId}
                        onPresetChange={setTlsPresetId}
                        canBind={canBindTLS}
                        busy={xrayBusy}
                        configured={Boolean(xrayStates[node.node_uuid]?.configured)}
                        onBind={() => void bindExistingTLS(node.node_uuid)}
                      />}
                      {detailTab === 'xray' && <NodeXrayClientManagement
                        inbounds={xrayInboundStates[node.node_uuid] ?? []}
                        managedInboundTags={managedInboundStates[node.node_uuid]}
                        runtime={xrayStates[node.node_uuid]}
                        inboundTag={xrayInboundTag}
                        onInboundTagChange={setXrayInboundTag}
                        usersJson={xrayUsersJSON}
                        onUsersJsonChange={setXrayUsersJSON}
                        busy={xrayBusy}
                        onManageInbound={(tag, enabled) => void changeManagedInbound(node.node_uuid, tag, enabled)}
                        onSyncUsers={() => void synchronizeInboundUsers(node.node_uuid)}
                      />}
                      {detailTab === 'xray' && <NodeXrayRuntimeControls
                        imageVersion={xrayVersion}
                        region={xrayRegion}
                        configuration={xrayConfig}
                        configured={Boolean(xrayStates[node.node_uuid]?.configured)}
                        busy={xrayBusy}
                        onImageVersionChange={setXrayVersion}
                        onRegionChange={setXrayRegion}
                        onConfigurationChange={setXrayConfig}
                        onGenerateSample={demoXray}
                        onCommand={action => void changeXray(node.node_uuid, action)}
                        onRefresh={() => void readXray(node.node_uuid)}
                      />}
                      {detailTab === 'xray' && <NodeXrayUsage
                        data={xrayUsageStates[node.node_uuid]}
                        busy={xrayBusy}
                        onRefresh={() => void readXrayUsage(node.node_uuid)}
                      />}
                    </div>
                  )}
                </div>
              )}
              {detailTab === 'blazecore' && node.status === 'approved' && canRead && <NodeBlazeCorePanel
                node={node} canManage={canManageXray}
                canReadGroups={hasPermission(admin, 'groups', 'read')}
                canReadPresets={hasPermission(admin, 'cores', 'read')} canBindTLS={canBindTLS}
                canReadSettings={hasPermission(admin, 'settings', 'read')} />}
              {detailTab === 'overview' && canApprove && node.status === 'pending' && <Button size="sm" disabled={loading} onClick={() => void decide(node.node_uuid, 'approve')}>Подтвердить</Button>}
              {detailTab === 'operations' && canApprove && node.status !== 'revoked' && (
                <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="outline" className="text-destructive" size="sm" disabled={loading}>Отозвать регистрацию</Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Отозвать регистрацию этой Node?</AlertDialogTitle>
                        <AlertDialogDescription>
                          Node потеряет разрешение на управление через WayLane. Отозванную регистрацию нельзя подтвердить повторно — понадобится новая регистрация Node.
                          Agent и файлы на сервере этой операцией не удаляются.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Отмена</AlertDialogCancel>
                        <AlertDialogAction disabled={loading} onClick={() => void decide(node.node_uuid, 'revoke')}>Отозвать</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              )}
            </div>
          ))}
        </div>
      </CardContent>
      <AlertDialog open={releaseConfirmation !== null} onOpenChange={open => { if (!open) setReleaseConfirmation(null) }}>
        <AlertDialogContent><AlertDialogHeader>
          <AlertDialogTitle>{t('nodes.workspace.' + (releaseConfirmation?.action === 'update' ? 'confirmUpdate' : 'confirmReconnect'))}</AlertDialogTitle>
          <AlertDialogDescription>{t('nodes.workspace.' + (releaseConfirmation?.action === 'update' ? 'updateWarning' : 'reconnectWarning'))}</AlertDialogDescription>
        </AlertDialogHeader>
          {releaseConfirmation?.action === 'update' && <p className="break-all text-xs text-muted-foreground">{releaseConfirmation.image}</p>}
          <AlertDialogFooter><AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={releaseBusy} onClick={event => { event.preventDefault(); void confirmNodeLifecycle() }}>{t('nodes.blazecore.confirm')}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={registryConfirmation !== null} onOpenChange={open => { if (!open) setRegistryConfirmation(null) }}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t('nodes.workspace.confirmRegistryDelete')}</AlertDialogTitle>
          <AlertDialogDescription>{registryConfirmation?.repository}</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>{t('nodes.blazecore.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={registryBusy} onClick={event => { event.preventDefault(); void confirmRegistryDelete() }}>{t('nodes.blazecore.confirm')}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

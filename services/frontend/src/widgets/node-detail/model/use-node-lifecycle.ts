import { useState } from 'react'
import { type NodeReleaseOperation, OFFICIAL_NODE_REPOSITORY, approvedNodeReleaseImage, withNodeReleaseRepository } from '@/entities/node'
import { type NodeRegistryProfile, type RegistryDraft } from '@/features/manage-node-credentials'
import { $fetch } from '@/shared/api/http'
import { toast } from 'sonner'

function useReleaseState() {
  const [releaseTarget, setReleaseTarget] = useState<string | null>(null)
  const [releaseTargets, setReleaseTargets] = useState<Record<string, string>>({})
  const [releaseStates, setReleaseStates] = useState<Record<string, NodeReleaseOperation>>({})
  const [releaseBusy, setReleaseBusy] = useState(false)
  const [releaseConfirmation, setReleaseConfirmation] = useState<{ uuid: string; action: 'update' | 'reconnect'; image: string; generation: number } | null>(null)
  return { releaseTarget, setReleaseTarget, releaseTargets, setReleaseTargets, releaseStates, setReleaseStates, releaseBusy, setReleaseBusy, releaseConfirmation, setReleaseConfirmation }
}

function useRegistryState() {
  const [registryProfiles, setRegistryProfiles] = useState<Record<string, NodeRegistryProfile[]>>({})
  const [registryDraft, setRegistryDraft] = useState<RegistryDraft>({ repository: '', username: '', password: '' })
  const [registryBusy, setRegistryBusy] = useState(false)
  const [registryConfirmation, setRegistryConfirmation] = useState<{ uuid: string; repository: string } | null>(null)
  return { registryProfiles, setRegistryProfiles, registryDraft, setRegistryDraft, registryBusy, setRegistryBusy, registryConfirmation, setRegistryConfirmation }
}

type LifecycleContext = ReturnType<typeof useReleaseState> & ReturnType<typeof useRegistryState> & { canApprove: boolean; canReconnect: boolean }
type RegistryRefresh = (uuid: string) => Promise<void>

function bindLoadNodeLifecycle({ setReleaseStates }: Pick<LifecycleContext, 'setReleaseStates'>) {
  return async (uuid: string) => {
    try {
      const state = await $fetch<NodeReleaseOperation>(
        '/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/operation')
      setReleaseStates(previous => ({ ...previous, [uuid]: state }))
    } catch (error) {
      setReleaseStates(previous => { const next = { ...previous }; delete next[uuid]; return next })
      toast.error(error instanceof Error ? error.message : 'Не удалось получить операцию Node')
    }
  }
}

function bindRequestNodeLifecycle({ releaseTargets, releaseStates, releaseBusy, setReleaseConfirmation, registryProfiles, canApprove, canReconnect }: Pick<LifecycleContext, 'releaseTargets' | 'releaseStates' | 'releaseBusy' | 'setReleaseConfirmation' | 'registryProfiles' | 'canApprove' | 'canReconnect'>) {
  return async (uuid: string, action: 'update' | 'reconnect') => {
    if (!(action === 'update' ? canApprove : canReconnect) || releaseBusy || !releaseStates[uuid] || ['pending', 'queued', 'running'].includes(releaseStates[uuid].status)) return
    const image = releaseTargets[uuid]?.trim() ?? ''
    if (action === 'update' && (!registryProfiles[uuid] || !approvedNodeReleaseImage(image,
      registryProfiles[uuid].map(profile => profile.repository)))) {
      toast.error('Укажите точный digest образа из разрешённого GHCR или собственного Registry')
      return
    }
    setReleaseConfirmation({ uuid, action, image, generation: releaseStates[uuid]?.generation ?? 0 })
  }
}

function postNodeLifecycle({ uuid, action, image, generation }: NonNullable<LifecycleContext['releaseConfirmation']>) {
  return $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/operation', {
    method: 'POST',
    body: {
      action,
      expected_generation: generation,
      ...(action === 'update' ? { image } : {}),
    },
  })
}

function bindConfirmNodeLifecycle({ releaseBusy, setReleaseBusy, releaseConfirmation, setReleaseConfirmation, canApprove, canReconnect }: Pick<LifecycleContext, 'releaseBusy' | 'setReleaseBusy' | 'releaseConfirmation' | 'setReleaseConfirmation' | 'canApprove' | 'canReconnect'>, loadNodeLifecycle: RegistryRefresh) {
  return async () => {
    if (!releaseConfirmation || !(releaseConfirmation.action === 'update' ? canApprove : canReconnect) || releaseBusy) return
    const { uuid, action, image, generation } = releaseConfirmation
    setReleaseConfirmation(null)
    setReleaseBusy(true)
    try {
      await postNodeLifecycle({ uuid, action, image, generation })
      toast.success(action === 'update' ? 'Обновление Node поставлено в очередь Agent' : 'Переподключение WSS запрошено')
      await loadNodeLifecycle(uuid)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось запустить жизненный цикл Node')
      await loadNodeLifecycle(uuid)
    } finally { setReleaseBusy(false) }
  }
}

function bindLoadNodeRegistries({ setReleaseTargets, setRegistryProfiles }: Pick<LifecycleContext, 'setReleaseTargets' | 'setRegistryProfiles'>) {
  return async (uuid: string) => {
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
}

function putNodeRegistry(uuid: string, draft: RegistryDraft) {
  return $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/registries', {
    method: 'PUT', body: {
      repository: draft.repository.trim(), username: draft.username.trim(),
      ...(draft.password ? { password: draft.password } : {}),
    },
  })
}

function bindSaveNodeRegistry({ registryProfiles, setRegistryDraft, registryBusy, setRegistryBusy, canApprove }: Pick<LifecycleContext, 'registryProfiles' | 'setRegistryDraft' | 'registryBusy' | 'setRegistryBusy' | 'canApprove'>, loadNodeRegistries: RegistryRefresh) {
  return async (uuid: string, draft: RegistryDraft) => {
    if (!canApprove || registryBusy || !registryProfiles[uuid] || !draft.repository.trim()) return false
    if (draft.repository.trim() === OFFICIAL_NODE_REPOSITORY) {
      toast.error('Общий доступ GHCR настраивается в разделе «Реестры образов»')
      return false
    }
    setRegistryBusy(true)
    try {
      await putNodeRegistry(uuid, draft)
      setRegistryDraft({ repository: '', username: '', password: '' })
      await loadNodeRegistries(uuid)
      toast.success('Registry сохранён для выбранной Node')
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось сохранить Registry')
      return false
    } finally { setRegistryBusy(false) }
  }
}

function bindSetDefaultNodeRegistry({ setReleaseTargets, registryBusy, setRegistryBusy, canApprove }: Pick<LifecycleContext, 'setReleaseTargets' | 'registryBusy' | 'setRegistryBusy' | 'canApprove'>, loadNodeRegistries: RegistryRefresh) {
  return async (uuid: string, repository: string) => {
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
}

function bindDeleteNodeRegistry({ registryBusy, setRegistryConfirmation, canApprove }: Pick<LifecycleContext, 'registryBusy' | 'setRegistryConfirmation' | 'canApprove'>) {
  return async (uuid: string, repository: string) => {
    if (!canApprove || registryBusy) return
    setRegistryConfirmation({ uuid, repository })
  }
}

function deleteRegistryProfile(uuid: string, repository: string) {
  return $fetch('/api/node-registry/nodes/' + encodeURIComponent(uuid) + '/registries', {
    method: 'DELETE', body: { repository },
  })
}

function bindConfirmRegistryDelete({ setReleaseTargets, registryBusy, setRegistryBusy, registryConfirmation, setRegistryConfirmation, canApprove }: Pick<LifecycleContext, 'setReleaseTargets' | 'registryBusy' | 'setRegistryBusy' | 'registryConfirmation' | 'setRegistryConfirmation' | 'canApprove'>, loadNodeRegistries: RegistryRefresh) {
  return async () => {
    if (!canApprove || registryBusy || !registryConfirmation) return
    const { uuid, repository } = registryConfirmation
    setRegistryConfirmation(null)
    setRegistryBusy(true)
    try {
      await deleteRegistryProfile(uuid, repository)
      await loadNodeRegistries(uuid)
      setReleaseTargets(previous => (previous[uuid] ?? '').startsWith(repository + '@sha256:')
        ? { ...previous, [uuid]: withNodeReleaseRepository(OFFICIAL_NODE_REPOSITORY) } : previous)
      toast.success('Настройки Registry удалены для этой Node')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось удалить Registry')
    } finally { setRegistryBusy(false) }
  }
}

export function useNodeLifecycle(canApprove: boolean, canReconnect: boolean) {
  const release = useReleaseState()
  const registry = useRegistryState()
  const context = { ...release, ...registry, canApprove, canReconnect }
  const loadNodeLifecycle = bindLoadNodeLifecycle(context)
  const loadNodeRegistries = bindLoadNodeRegistries(context)
  return {
    ...release,
    ...registry,
    loadNodeLifecycle, loadNodeRegistries,
    requestNodeLifecycle: bindRequestNodeLifecycle(context),
    confirmNodeLifecycle: bindConfirmNodeLifecycle(context, loadNodeLifecycle),
    saveNodeRegistry: bindSaveNodeRegistry(context, loadNodeRegistries),
    setDefaultNodeRegistry: bindSetDefaultNodeRegistry(context, loadNodeRegistries),
    deleteNodeRegistry: bindDeleteNodeRegistry(context),
    confirmRegistryDelete: bindConfirmRegistryDelete(context, loadNodeRegistries),
  }
}

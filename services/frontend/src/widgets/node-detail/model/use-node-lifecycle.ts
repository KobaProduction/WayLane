import { useState, type Dispatch, type SetStateAction } from 'react'
import { OFFICIAL_NODE_REPOSITORY, approvedNodeReleaseImage, withNodeReleaseRepository,
  type NodeOperationAction, type NodeRegistration } from '@/entities/node'
import { type NodeRegistryProfile, type RegistryDraft } from '@/features/manage-node-credentials'
import { $fetch } from '@/shared/api/http'
import { toast } from 'sonner'
import { useNodeReleaseWorkflow } from './use-node-release-workflow'

function useRegistryState() {
  const [registryProfiles, setRegistryProfiles] = useState<Record<string, NodeRegistryProfile[]>>({})
  const [registryDraft, setRegistryDraft] = useState<RegistryDraft>({ repository: '', username: '', password: '' })
  const [registryBusy, setRegistryBusy] = useState(false)
  const [registryConfirmation, setRegistryConfirmation] = useState<{ uuid: string; repository: string } | null>(null)
  return { registryProfiles, setRegistryProfiles, registryDraft, setRegistryDraft, registryBusy, setRegistryBusy, registryConfirmation, setRegistryConfirmation }
}

type LifecycleContext = ReturnType<typeof useNodeReleaseWorkflow> & ReturnType<typeof useRegistryState> & {
  canApprove: boolean; canReconnect: boolean; releaseTargets: Record<string, string>
  setReleaseTargets: Dispatch<SetStateAction<Record<string, string>>>
}
type RegistryRefresh = (uuid: string) => Promise<void>

function bindRequestNodeLifecycle({ releaseTargets, releaseBusy, requestRelease, registryProfiles, canApprove, canReconnect }: Pick<LifecycleContext, 'releaseTargets' | 'releaseBusy' | 'requestRelease' | 'registryProfiles' | 'canApprove' | 'canReconnect'>) {
  return async (uuid: string, action: NodeOperationAction) => {
    if (!(action === 'update' ? canApprove : canReconnect) || releaseBusy) return
    const image = releaseTargets[uuid]?.trim() ?? ''
    if (action === 'update' && (!registryProfiles[uuid] || !approvedNodeReleaseImage(image,
      registryProfiles[uuid].map(profile => profile.repository)))) {
      toast.error('Выберите образ с digest из разрешённого GHCR или собственного реестра')
      return
    }
    requestRelease(uuid, action, image)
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

export function useNodeLifecycle(canApprove: boolean, canReconnect: boolean, node?: NodeRegistration) {
  const release = useNodeReleaseWorkflow({ node, update: canApprove, reconnect: canReconnect })
  const registry = useRegistryState()
  const [releaseTargets, setReleaseTargets] = useState<Record<string, string>>({})
  const context = { ...release, ...registry, canApprove, canReconnect, releaseTargets, setReleaseTargets }
  const loadNodeRegistries = bindLoadNodeRegistries(context)
  return {
    ...release, ...registry, releaseTargets, setReleaseTargets, loadNodeRegistries,
    requestNodeLifecycle: bindRequestNodeLifecycle(context),
    saveNodeRegistry: bindSaveNodeRegistry(context, loadNodeRegistries),
    setDefaultNodeRegistry: bindSetDefaultNodeRegistry(context, loadNodeRegistries),
    deleteNodeRegistry: bindDeleteNodeRegistry(context),
    confirmRegistryDelete: bindConfirmRegistryDelete(context, loadNodeRegistries),
  }
}

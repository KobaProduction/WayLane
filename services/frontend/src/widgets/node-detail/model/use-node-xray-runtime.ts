import { useState } from 'react'
import { bindNodeXrayTlsPreset, readNodeXrayTlsBindings, type AgentTLSBinding, type TLSPresetSummary } from '@/features/manage-node-tls'
import { type XrayUsageState, type XrayInboundInfo, type XrayStatus, type EditorCoreOption } from '@/entities/node'
import {
  applySavedNodeXrayCore,
  hasXrayGeneration,
  readNodeXrayInbounds,
  readNodeXrayManagedInbounds,
  readNodeXrayState,
  readNodeXrayUsage,
  readSavedXrayCoreOptions,
  replaceNodeXrayInboundUsers,
  sendNodeXrayCommand,
  setNodeXrayManagedInbound,
  synchronizeSavedNodeXrayRouting,
  type XrayCommand,
} from '@/features/manage-node-xray'
import { toast } from 'sonner'

function useXrayRuntimeState() {
  const [xrayTarget, setXrayTarget] = useState<string | null>(null)
  const [xrayStates, setXrayStates] = useState<Record<string, XrayStatus>>({})
  const [xrayUsageStates, setXrayUsageStates] = useState<Record<string, XrayUsageState>>({})
  const [xrayVersion, setXrayVersion] = useState('26.10.21')
  const [xrayRegion, setXrayRegion] = useState('')
  const [xrayConfig, setXrayConfig] = useState('')
  const [xrayBusy, setXrayBusy] = useState(false)
  return { xrayTarget, setXrayTarget, xrayStates, setXrayStates, xrayUsageStates, setXrayUsageStates, xrayVersion, setXrayVersion, xrayRegion, setXrayRegion, xrayConfig, setXrayConfig, xrayBusy, setXrayBusy }
}

function useManagedInboundState() {
  const [xrayInboundTag, setXrayInboundTag] = useState('waylane-socks5-qa')
  const [xrayInboundStates, setXrayInboundStates] = useState<Record<string, XrayInboundInfo[]>>({})
  const [managedInboundStates, setManagedInboundStates] = useState<Record<string, string[]>>({})
  const [xrayUsersJSON, setXrayUsersJSON] = useState('')
  const [editorCoreIds, setEditorCoreIds] = useState<Record<string, string>>({})
  const [editorCores, setEditorCores] = useState<EditorCoreOption[]>([])
  return { xrayInboundTag, setXrayInboundTag, xrayInboundStates, setXrayInboundStates, managedInboundStates, setManagedInboundStates, xrayUsersJSON, setXrayUsersJSON, editorCoreIds, setEditorCoreIds, editorCores, setEditorCores }
}

function useXrayTlsState() {
  const [tlsPresetId, setTlsPresetId] = useState('')
  const [tlsInboundTag, setTlsInboundTag] = useState('')
  const [agentTLSBindings, setAgentTLSBindings] = useState<Record<string, AgentTLSBinding[]>>({})
  const [tlsPresetChoices, setTlsPresetChoices] = useState<TLSPresetSummary[]>([])
  return { tlsPresetId, setTlsPresetId, tlsInboundTag, setTlsInboundTag, agentTLSBindings, setAgentTLSBindings, tlsPresetChoices, setTlsPresetChoices }
}

type RuntimeState = ReturnType<typeof useXrayRuntimeState> & ReturnType<typeof useManagedInboundState> & ReturnType<typeof useXrayTlsState>
type RuntimeContext = RuntimeState & { canManageXray: boolean }

async function runXrayOperation(setBusy: RuntimeState['setXrayBusy'], operation: () => Promise<void>, failure: string) {
  setBusy(true)
  try { await operation() }
  catch (error) { toast.error(error instanceof Error ? error.message : failure) }
  finally { setBusy(false) }
}

function bindReadXray({ setXrayStates, setEditorCoreIds }: Pick<RuntimeContext, 'setXrayStates' | 'setEditorCoreIds'>) {
  return async (uuid: string) => {
    try {
      const state = await readNodeXrayState(uuid)
      setXrayStates(prev => ({ ...prev, [uuid]: state }))
      setEditorCoreIds(prev => prev[uuid] ? prev : {
        ...prev, [uuid]: state.source_core_id ? String(state.source_core_id) : '',
      })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось получить статус Xray')
    }
  }
}

function bindReadXrayInbounds({ setXrayInboundStates }: Pick<RuntimeContext, 'setXrayInboundStates'>) {
  return async (uuid: string) => {
    try {
      const response = await readNodeXrayInbounds(uuid)
      setXrayInboundStates(previous => ({ ...previous, [uuid]: response.inbounds }))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось прочитать Xray inbounds')
    }
  }
}

function bindReadXrayUsage({ setXrayUsageStates }: Pick<RuntimeContext, 'setXrayUsageStates'>) {
  return async (uuid: string) => {
    try {
      const values = await readNodeXrayUsage(uuid)
      setXrayUsageStates(previous => ({ ...previous, [uuid]: values }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось загрузить счётчики Xray')
    }
  }
}

function bindReadManagedInbounds({ setManagedInboundStates }: Pick<RuntimeContext, 'setManagedInboundStates'>) {
  return async (uuid: string) => {
    setManagedInboundStates(previous => {
      const next = { ...previous }
      delete next[uuid]
      return next
    })
    try {
      const response = await readNodeXrayManagedInbounds(uuid)
      setManagedInboundStates(previous => ({ ...previous, [uuid]: response.inbound_tags }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось загрузить управление подписками')
    }
  }
}

function bindChangeManagedInbound({ xrayStates, setXrayBusy, canManageXray }: Pick<RuntimeContext, 'xrayStates' | 'setXrayBusy' | 'canManageXray'>, { readXray, readXrayInbounds, readManagedInbounds }: Pick<RuntimeReaders, 'readXray' | 'readXrayInbounds' | 'readManagedInbounds'>) {
  return async (uuid: string, tag: string, enabled: boolean) => {
    if (!canManageXray) return
    const generation = xrayStates[uuid]?.generation
    if (!hasXrayGeneration(generation)) {
      toast.error('Обновите состояние Xray перед изменением доступа')
      return
    }
    await runXrayOperation(setXrayBusy, async () => {
      await setNodeXrayManagedInbound(uuid, tag, enabled, generation)
      toast.success('Изменение синхронизации подписок поставлено в очередь Node')
      await Promise.all([readManagedInbounds(uuid), readXray(uuid), readXrayInbounds(uuid)])
    }, 'Не удалось настроить автоматическую синхронизацию')
  }
}

function bindRefreshTLSBindings({ setAgentTLSBindings }: Pick<RuntimeContext, 'setAgentTLSBindings'>) {
  return async (uuid: string) => {
    try {
      const response = await readNodeXrayTlsBindings(uuid)
      setAgentTLSBindings(previous => ({ ...previous, [uuid]: response.bindings }))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось получить TLS-привязки')
    }
  }
}

function bindReadEditorCores({ setEditorCores }: Pick<RuntimeContext, 'setEditorCores'>) {
  return async () => {
    try {
      const list = await readSavedXrayCoreOptions()
      setEditorCores(list.cores.filter(core => core.type === 'xray'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось загрузить профили Xray из Core Editor')
    }
  }
}

function bindApplyEditorCore({ xrayStates, setXrayBusy, editorCoreIds, canManageXray }: Pick<RuntimeContext, 'xrayStates' | 'setXrayBusy' | 'editorCoreIds' | 'canManageXray'>, { readXray, readXrayInbounds }: Pick<RuntimeReaders, 'readXray' | 'readXrayInbounds'>) {
  return async (uuid: string) => {
    if (!canManageXray) return
    const coreId = Number(editorCoreIds[uuid] ?? '')
    if (!Number.isSafeInteger(coreId) || coreId < 1) {
      toast.error('Сначала выберите сохранённый профиль Xray')
      return
    }
    await runXrayOperation(setXrayBusy, async () => {
      await applySavedNodeXrayCore(uuid, coreId, xrayStates[uuid]?.generation ?? 0)
      toast.success('Применение Xray Core поставлено в очередь Node. Подтверждение применения проверьте в статусе Xray.')
      await readXray(uuid)
      await readXrayInbounds(uuid)
    }, 'Не удалось применить профиль Xray')
  }
}

function bindSynchronizeEditorRouting({ xrayStates, setXrayBusy, editorCoreIds }: Pick<RuntimeContext, 'xrayStates' | 'setXrayBusy' | 'editorCoreIds'>, { readXray }: Pick<RuntimeReaders, 'readXray'>) {
  return async (uuid: string) => {
    const generation = xrayStates[uuid]?.generation
    const coreId = Number(editorCoreIds[uuid] ?? '')
    if (!hasXrayGeneration(generation) || !Number.isSafeInteger(coreId) || coreId < 1) {
      toast.error('Укажите существующий Core ID и обновите состояние Agent')
      return
    }
    await runXrayOperation(setXrayBusy, async () => {
      await synchronizeSavedNodeXrayRouting(uuid, coreId, generation)
      toast.success('Маршрутизация сохранённого Core Editor поставлена в очередь Xray')
      await readXray(uuid)
    }, 'Маршрутизация не синхронизирована')
  }
}

function bindBindExistingTLS({ xrayStates, setXrayBusy, tlsPresetId, tlsInboundTag }: Pick<RuntimeContext, 'xrayStates' | 'setXrayBusy' | 'tlsPresetId' | 'tlsInboundTag'>, { readXray, refreshTLSBindings }: Pick<RuntimeReaders, 'readXray' | 'refreshTLSBindings'>) {
  return async (uuid: string) => {
    const generation = xrayStates[uuid]?.generation
    if (!hasXrayGeneration(generation) || !tlsPresetId || !tlsInboundTag.trim()) {
      toast.error('Выберите TLS-пресет и inbound, обновите статус Xray')
      return
    }
    await runXrayOperation(setXrayBusy, async () => {
      await bindNodeXrayTlsPreset(uuid, tlsInboundTag.trim(), tlsPresetId, generation)
      toast.success('TLS-пресет привязан, обновление Xray поставлено в очередь. Проверьте поколение применения.')
      await readXray(uuid)
      await refreshTLSBindings(uuid)
    }, 'TLS-привязка не выполнена')
  }
}

function bindDemoXray({ setXrayConfig }: Pick<RuntimeContext, 'setXrayConfig'>) {
  return () => {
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
}

function bindChangeXray({ xrayStates, xrayVersion, xrayRegion, xrayConfig, setXrayBusy, canManageXray }: Pick<RuntimeContext, 'xrayStates' | 'xrayVersion' | 'xrayRegion' | 'xrayConfig' | 'setXrayBusy' | 'canManageXray'>, { readXray }: Pick<RuntimeReaders, 'readXray'>) {
  return async (uuid: string, action: XrayCommand) => {
    if (!canManageXray) return
    await runXrayOperation(setXrayBusy, async () => {
      await sendNodeXrayCommand(uuid, {
        action, version: xrayVersion, region: xrayRegion, config: xrayConfig, generation: xrayStates[uuid]?.generation,
      })
      toast.success('Операция Xray поставлена в очередь. Результат будет доступен после подтверждения Node.')
      await readXray(uuid)
    }, 'Не удалось отправить команду Xray')
  }
}

function bindSynchronizeInboundUsers({ xrayStates, setXrayBusy, xrayInboundTag, xrayUsersJSON, canManageXray }: Pick<RuntimeContext, 'xrayStates' | 'setXrayBusy' | 'xrayInboundTag' | 'xrayUsersJSON' | 'canManageXray'>, { readXray, readXrayInbounds }: Pick<RuntimeReaders, 'readXray' | 'readXrayInbounds'>) {
  return async (uuid: string) => {
    if (!canManageXray) return
    await runXrayOperation(setXrayBusy, async () => {
      await replaceNodeXrayInboundUsers(uuid, xrayInboundTag, xrayUsersJSON, xrayStates[uuid]?.generation)
      toast.success('Синхронизация клиентов Xray поставлена в очередь. Проверьте применение на Node.')
      await readXray(uuid)
      await readXrayInbounds(uuid)
    }, 'Ошибка синхронизации пользователей Xray')
  }
}

function bindRuntimeReaders(context: RuntimeContext) {
  return {
    readXray: bindReadXray(context),
    readXrayInbounds: bindReadXrayInbounds(context),
    readXrayUsage: bindReadXrayUsage(context),
    readManagedInbounds: bindReadManagedInbounds(context),
    refreshTLSBindings: bindRefreshTLSBindings(context),
    readEditorCores: bindReadEditorCores(context),
  }
}

type RuntimeReaders = ReturnType<typeof bindRuntimeReaders>

function bindRuntimeCommands(context: RuntimeContext, readers: RuntimeReaders) {
  return {
    changeManagedInbound: bindChangeManagedInbound(context, readers),
    applyEditorCore: bindApplyEditorCore(context, readers),
    synchronizeEditorRouting: bindSynchronizeEditorRouting(context, readers),
    bindExistingTLS: bindBindExistingTLS(context, readers),
    demoXray: bindDemoXray(context),
    changeXray: bindChangeXray(context, readers),
    synchronizeInboundUsers: bindSynchronizeInboundUsers(context, readers),
  }
}

export function useNodeXrayRuntime(canManageXray: boolean) {
  const state = { ...useXrayRuntimeState(), ...useManagedInboundState(), ...useXrayTlsState() }
  const context = { ...state, canManageXray }
  const readers = bindRuntimeReaders(context)
  return { ...state, ...readers, ...bindRuntimeCommands(context, readers) }
}

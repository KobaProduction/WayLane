import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { certificateExpiry, validTlsWorkspaceTab, type TlsPreset as Preset } from '@/entities/tls'
import { $fetch } from '@/shared/api/http'
import { tlsRotationNotice, type TlsRotationResult } from './tls-rotation-notice'

const base = '/api/tls-presets'
const errorMessage = (reason: unknown) =>
  reason instanceof Error ? reason.message : 'Неизвестная ошибка сервера'

function useTlsCatalogState() {
  const [presets, setPresets] = useState<Preset[]>([])
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const loadRevision = useRef(0)
  return { presets, setPresets, loading, setLoading, loaded, setLoaded, loadRevision }
}

function useTlsDraftState(searchParams: URLSearchParams) {
  const [activeId, setActiveId] = useState(() => searchParams.get('preset') ?? '')
  const [name, setName] = useState('')
  const [renamedName, setRenamedName] = useState('')
  const [certificate, setCertificate] = useState('')
  const [privateKey, setPrivateKey] = useState('')
  const [draftRevision, setDraftRevision] = useState<number | null>(null)
  const [webhookToken, setWebhookToken] = useState('')
  return { activeId, setActiveId, name, setName, renamedName, setRenamedName, certificate, setCertificate, privateKey, setPrivateKey, draftRevision, setDraftRevision, webhookToken, setWebhookToken }
}

function useTlsMutationState() {
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  return { error, setError, notice, setNotice, busy, setBusy }
}

function useTlsLocation() {
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = validTlsWorkspaceTab(searchParams.get('tab'))
  const [acmeOpened, setAcmeOpened] = useState(() => tab === 'acme')
  useEffect(() => {
    if (tab === 'acme') setAcmeOpened(true)
  }, [tab])
  return { searchParams, setSearchParams, tab, acmeOpened, setAcmeOpened }
}

function bindTlsNavigation({ searchParams, setSearchParams, setAcmeOpened }: ReturnType<typeof useTlsLocation>, { setNotice, setActiveId }: TlsState) {
  function selectTab(value: string) {
    const next = validTlsWorkspaceTab(value)
    setNotice('')
    if (next === 'acme') setAcmeOpened(true)
    const query = new URLSearchParams(searchParams)
    if (next === 'catalog') query.delete('tab')
    else query.set('tab', next)
    setSearchParams(query)
  }

  function selectPreset(id: string) {
    setActiveId(id)
    const query = new URLSearchParams(searchParams)
    if (id) query.set('preset', id)
    else query.delete('preset')
    setSearchParams(query, { replace: true })
  }

  return { selectTab, selectPreset }
}

type TlsState = ReturnType<typeof useTlsCatalogState> & ReturnType<typeof useTlsDraftState> & ReturnType<typeof useTlsMutationState>
type Context = TlsState & ReturnType<typeof bindTlsNavigation> & { selected: Preset | undefined }
type Load = () => Promise<void>
type Run = (action: Load) => Promise<void>

function commitTlsCatalog(items: Preset[], { setPresets, setLoaded, activeId, setActiveId, setRenamedName, setError }: Pick<Context, 'setPresets' | 'setLoaded' | 'activeId' | 'setActiveId' | 'setRenamedName' | 'setError'>) {
  setPresets(items)
  setLoaded(true)
  setError('')
  if (activeId && !items.some(p => p.id === activeId)) setActiveId('')
  if (activeId) setRenamedName(items.find(item => item.id === activeId)?.name ?? '')
}

function createTlsLoad(context: TlsState) {
  const { loadRevision, setLoading, setError } = context
  return async () => {
    const revision = ++loadRevision.current
    const isCurrent = () => revision === loadRevision.current
    setLoading(true)
    try {
      const items = await $fetch<Preset[]>(base)
      if (isCurrent()) commitTlsCatalog(items, context)
    } catch (reason) {
      if (isCurrent()) setError(errorMessage(reason))
      throw reason
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }
}

function useTlsLoad(state: TlsState) {
  const { loadRevision, activeId } = state
  const load = useMemo(() => createTlsLoad(state), [activeId])
  useEffect(() => {
    void load().catch(() => {})
    return () => { loadRevision.current++ }
  }, [load])
  return load
}

function createTlsMutationRun({ setError, setNotice, setBusy }: Pick<Context, 'setError' | 'setNotice' | 'setBusy'>) {
  return async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
}

function bindChoosePreset({ presets, setRenamedName, setCertificate, setPrivateKey, setDraftRevision, setWebhookToken, setNotice, selectPreset }: Pick<Context, 'presets' | 'setRenamedName' | 'setCertificate' | 'setPrivateKey' | 'setDraftRevision' | 'setWebhookToken' | 'setNotice' | 'selectPreset'>) {
  return (id: string) => {
    setNotice('')
    selectPreset(id)
    setRenamedName(presets.find(item => item.id === id)?.name ?? '')
    setCertificate('')
    setPrivateKey('')
    setDraftRevision(null)
    setWebhookToken('')
  }
}

function saveExistingCertificate({ selected, certificate, privateKey, draftRevision, setNotice }: Pick<Context, 'selected' | 'draftRevision' | 'certificate' | 'privateKey' | 'setNotice'>) {
  return async () => {
    if (!selected || draftRevision === null) throw new Error('Сначала загрузите текущую ревизию сертификата.')
    const result = await $fetch<TlsRotationResult>(base + '/' + selected.id, {
      method: 'PUT', body: { certificate, private_key: privateKey, expected_revision: draftRevision },
    })
    setNotice(tlsRotationNotice(result))
  }
}

function saveNewCertificate({ name, setRenamedName, certificate, privateKey, setNotice, selectPreset }: Pick<Context, 'name' | 'setRenamedName' | 'certificate' | 'privateKey' | 'setNotice' | 'selectPreset'>) {
  return async () => {
    if (!name.trim()) throw new Error('Введите название пресета.')
    const created = await $fetch<Preset>(base, {
      method: 'POST', body: { name: name.trim(), certificate, private_key: privateKey },
    })
    selectPreset(created.id)
    setRenamedName(created.name)
    setNotice('Сертификат сохранён. Его можно выбрать в конфигурации ядра.')

  }
}

function bindSaveCertificate(context: Context, run: Run, load: Load) {
  return async () => {
  const { activeId, certificate, privateKey, setCertificate, setPrivateKey, setDraftRevision } = context
    await run(async () => {
      if (!certificate.trim() || !privateKey.trim()) throw new Error('Укажите сертификат и закрытый ключ в формате PEM.')
      if (activeId) await saveExistingCertificate(context)()
      else await saveNewCertificate(context)()
      setCertificate('')
      setPrivateKey('')
      setDraftRevision(null)
      await load()
    })
  }
}

function bindRenamePreset({ activeId, renamedName, setNotice }: Pick<Context, 'activeId' | 'renamedName' | 'setNotice'>, run: Run, load: Load) {
  return async () => {
    await run(async () => {
      if (!activeId || !renamedName.trim()) throw new Error('Введите новое название пресета.')
      await $fetch(base + '/' + activeId + '/name', {
        method: 'PATCH', body: { name: renamedName.trim() },
      })
      await load()
      setNotice('Название сертификата обновлено.')
    })
  }
}

function bindDeletePreset({ activeId, setRenamedName, setCertificate, setPrivateKey, setWebhookToken, setNotice, selectPreset }: Pick<Context, 'activeId' | 'setRenamedName' | 'setCertificate' | 'setPrivateKey' | 'setWebhookToken' | 'setNotice' | 'selectPreset'>, run: Run, load: Load) {
  return async () => {
    if (!activeId) return
    await run(async () => {
      await $fetch(base + '/' + activeId, { method: 'DELETE' })
      selectPreset('')
      setRenamedName('')
      setCertificate('')
      setPrivateKey('')
      setWebhookToken('')
      await load()
      setNotice('TLS-пресет удалён.')
    })
  }
}

async function postTlsWebhook(activeId: string, webhookToken: string, certificate: string, privateKey: string) {
  const response = await window.fetch(base + '/' + activeId + '/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + webhookToken },
    body: JSON.stringify({ certificate, private_key: privateKey }),
  })
  if (!response.ok) throw new Error('Webhook отклонил обновление (HTTP ' + response.status + ')')
  return await response.json() as TlsRotationResult
}

function bindUpdateViaWebhook({ activeId, certificate, setCertificate, privateKey, setPrivateKey, webhookToken, setNotice }: Pick<Context, 'activeId' | 'certificate' | 'setCertificate' | 'privateKey' | 'setPrivateKey' | 'webhookToken' | 'setNotice'>, run: Run, load: Load) {
  return async () => {
    await run(async () => {
      if (!webhookToken || !certificate.trim() || !privateKey.trim()) {
        throw new Error('Для проверки укажите новый PEM сертификат, закрытый ключ и выпустите сервисный токен.')
      }
      const result = await postTlsWebhook(activeId, webhookToken, certificate, privateKey)
      setCertificate('')
      setPrivateKey('')
      setNotice(tlsRotationNotice(result))
      await load()
    })
  }
}

function bindGenerateToken({ activeId, setWebhookToken, setNotice }: Pick<Context, 'activeId' | 'setWebhookToken' | 'setNotice'>, run: Run) {
  return async () => {
    await run(async () => {
      const result = await $fetch<{ token: string }>(base + '/' + activeId + '/webhook-token', { method: 'POST' })
      setWebhookToken(result.token)
      setNotice('Сервисный токен перевыпущен. Сохраните его: он отображается только сейчас.')
    })
  }
}

function bindTlsActions(context: Context, load: Load) {
  const run = createTlsMutationRun(context)
  return {
    saveCertificate: bindSaveCertificate(context, run, load),
    renamePreset: bindRenamePreset(context, run, load),
    deletePreset: bindDeletePreset(context, run, load),
    updateViaWebhook: bindUpdateViaWebhook(context, run, load),
    generateToken: bindGenerateToken(context, run),
  }
}

export function useTlsWorkspace() {
  const location = useTlsLocation()
  const state = { ...useTlsCatalogState(), ...useTlsDraftState(location.searchParams), ...useTlsMutationState() }
  const nav = bindTlsNavigation(location, state)
  const load = useTlsLoad(state)
  const selected = state.presets.find(p => p.id === state.activeId)
  const expiry = certificateExpiry(selected?.not_after, Date.now())
  const context = { ...nav, ...state, selected }
  const trackDraft = (value: string, change: (value: string) => void) => {
    if (value && selected) state.setDraftRevision(previous => previous ?? selected.revision)
    change(value)
  }
  const fields = {
    setCertificate: (value: string) => trackDraft(value, state.setCertificate),
    setPrivateKey: (value: string) => trackDraft(value, state.setPrivateKey),
  }
  return { ...context, ...fields, tab: location.tab, acmeOpened: location.acmeOpened, selected, expiry, load, choosePreset: bindChoosePreset(context), ...bindTlsActions(context, load) }
}

export type TlsWorkspaceState = ReturnType<typeof useTlsWorkspace>

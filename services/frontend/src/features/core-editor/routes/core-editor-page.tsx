import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import PageHeader from '@/components/layout/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PersistValidationContext } from '@/features/core-editor/components/shared/persist-validation-context'
import { CoreEditorLayout } from '@/features/core-editor/components/shell/core-editor-layout'
import { CoreSectionTabsPlaceholder } from '@/features/core-editor/components/shell/core-section-sidebar'
import { CoreValidationOverview, filterValidationListBlockingErrors, type ValidationListItem } from '@/features/core-editor/components/shared/validation-summary'
import type { SectionHeaderAddPulse } from '@/features/core-editor/hooks/use-section-header-add-pulse'
import { useXrayPersistValidationItems } from '@/features/core-editor/hooks/use-xray-persist-validation-items'
import { WireGuardCoreForm } from '@/features/core-editor/components/wg/wireguard-form'
import { XrayAdvancedSection } from '@/features/core-editor/components/xray/xray-advanced-section'
import { XrayCoreEditor } from '@/features/core-editor/components/xray/xray-core-editor'
import { profileToPersistedConfig } from '@/features/core-editor/kit/xray-adapter'
import { getWireGuardPersistConfig } from '@/features/core-editor/kit/wireguard-adapter'
import { selectCoreEditorHasActualChanges } from '@/features/core-editor/kit/core-editor-change-state'
import { classifyCoreRefetch, coreServerFingerprint, shouldBlockCoreNavigation } from '@/features/core-editor/kit/core-editor-session'
import { isSupportedCoreEditorKind } from '@/features/core-editor/kit/core-kind'
import { useCoreEditorStore } from '@/features/core-editor/state/core-editor-store'
import type { WgCoreSection, XrayCoreSection } from '@/features/core-editor/state/core-editor-store'
import type { CoreKind } from '@waylane/core-kit'
import { getCoreConfig, getGetCoreConfigQueryKey, useCreateCoreConfig, useGetCoreConfig, useModifyCoreConfig } from '@/service/api'
import { queryClient } from '@/utils/query-client'
import { ArrowLeft } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useBeforeUnload, useBlocker, useNavigate, useParams, useSearchParams, type BlockerFunction } from 'react-router'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import useDirDetection from '@/hooks/use-dir-detection'

type LoadingCoreKind = 'xray' | 'wg'

function loadingSectionPageHeaderProps(coreKind?: LoadingCoreKind): { title: string; description?: string } {
  if (coreKind === 'wg') {
    return {
      title: 'coreEditor.section.inbounds',
      description: 'coreEditor.sectionDesc.wgInterface',
    }
  }
  if (coreKind === 'xray') {
    return {
      title: 'coreEditor.section.inbounds',
      description: 'coreEditor.sectionDesc.inbounds',
    }
  }
  return {
    title: 'coreEditor.loading.title',
    description: 'coreEditor.loading.description',
  }
}

/** Mirrors {@link CoreEditorLayout} shell: header → section header → tabs → list toolbar + table rows → sticky save bar. */
function CoreEditorLoadingSkeleton({ coreKind }: { coreKind?: LoadingCoreKind }) {
  const listGridCols = '24px 28px 52px minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) 44px' as const
  const pageHeader = loadingSectionPageHeaderProps(coreKind)
  const neutral = coreKind === undefined
  const formLike = neutral || coreKind === 'wg'

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-0" aria-busy="true">
      <div className="px-4 pt-3 pb-2 md:pt-6 md:pb-0">
        <div className="flex min-w-0 items-start gap-2 sm:items-center sm:gap-3">
          <Skeleton className="h-10 w-10 shrink-0 rounded-md" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:gap-3">
            <Skeleton className="h-10 min-h-10 min-w-0 flex-1 sm:max-w-md" />
            <Skeleton className="h-10 w-24 shrink-0 sm:w-52" />
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <PageHeader title={pageHeader.title} description={pageHeader.description} className="flex-wrap gap-x-3 gap-y-2 py-2 sm:gap-3 sm:py-3" />

        {neutral ? (
          <div className="border-b px-4">
            <div className="flex min-w-0 gap-2 overflow-hidden py-2">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-9 w-24 shrink-0 rounded-md sm:w-32" />
              ))}
            </div>
          </div>
        ) : (
          <CoreSectionTabsPlaceholder kind={coreKind} />
        )}

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4">
          {formLike ? (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
                {Array.from({ length: 4 }, (_, i) => (
                  <div key={i} className="space-y-2">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-10 w-full rounded-md" />
                  </div>
                ))}
                <div className="space-y-2 sm:col-span-2">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-28 w-full rounded-md" />
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Skeleton className="h-10 w-full max-w-md rounded-md" />
                <div className="flex shrink-0 justify-end gap-2">
                  <Skeleton className="h-9 w-16 rounded-md" />
                  <Skeleton className="h-9 w-16 rounded-md" />
                </div>
              </div>

              <div
                className="text-muted-foreground bg-background/80 grid min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-xs font-semibold tracking-wide uppercase"
                style={{ gridTemplateColumns: listGridCols }}
                aria-hidden
              >
                <Skeleton className="mx-auto h-3 w-3 justify-self-center rounded-sm" />
                <Skeleton className="mx-auto h-3 w-3.5 rounded-[3px]" />
                <Skeleton className="h-3 w-6" />
                <Skeleton className="h-3 w-8" />
                <Skeleton className="h-3 w-14" />
                <Skeleton className="h-3 w-10" />
                <Skeleton className="h-3 w-6 justify-self-end" />
              </div>

              {Array.from({ length: 4 }, (_, row) => (
                <div key={row} className="bg-background grid min-w-0 items-center gap-3 overflow-hidden rounded-md border px-3 py-3" style={{ gridTemplateColumns: listGridCols }}>
                  <Skeleton className="mx-auto size-5 rounded-md" />
                  <Skeleton className="mx-auto h-3.5 w-3.5 rounded-[3px]" />
                  <Skeleton className="h-4 w-6 shrink-0" />
                  <Skeleton className="h-4 w-full max-w-40 min-w-0" />
                  <Skeleton className="h-4 w-full max-w-36 min-w-0" />
                  <Skeleton className="h-4 w-full max-w-16 min-w-0" />
                  <Skeleton className="size-8 justify-self-end rounded-md" />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="bg-background/95 supports-backdrop-filter:bg-background/80 sticky bottom-0 z-20 flex flex-col gap-3 border-t px-4 py-3 backdrop-blur sm:flex-row sm:items-center sm:justify-end">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <div className="flex items-center gap-2 pr-2">
            <Skeleton className="size-4 rounded-sm" />
            <Skeleton className="h-4 w-28" />
          </div>
          <Skeleton className="h-9 w-20 rounded-md" />
          <Skeleton className="h-9 w-16 rounded-md" />
        </div>
      </div>
    </div>
  )
}

export default function CoreEditorPage() {
  const dir = useDirDetection()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { coreId: coreIdParam } = useParams<{ coreId: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const isNew = coreIdParam === 'new'
  const numericId = coreIdParam && !isNew ? Number(coreIdParam) : NaN
  const validId = Number.isSafeInteger(numericId) && numericId > 0

  const {
    data: coreData,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = useGetCoreConfig(validId ? numericId : 0, {
    query: {
      enabled: validId,
      retry: false,
      networkMode: 'always',
      queryFn: ({ signal }) => getCoreConfig(numericId, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }),
    },
  })

  const initFromCore = useCoreEditorStore(s => s.initFromCore)
  const initNew = useCoreEditorStore(s => s.initNew)
  const reset = useCoreEditorStore(s => s.reset)
  const hydrated = useCoreEditorStore(s => s.hydrated)
  const kind = useCoreEditorStore(s => s.kind)
  const coreName = useCoreEditorStore(s => s.coreName)
  const setCoreName = useCoreEditorStore(s => s.setCoreName)
  const hasActualChanges = useCoreEditorStore(selectCoreEditorHasActualChanges)
  const discardDraft = useCoreEditorStore(s => s.discardDraft)
  const serverBaseline = useCoreEditorStore(s => s.serverHydratedFingerprint)
  const rawPending = useCoreEditorStore(s => s.monacoDirty || s.rawSectionPending)
  const restartNodes = useCoreEditorStore(s => s.restartNodes)
  const setRestartNodes = useCoreEditorStore(s => s.setRestartNodes)
  const switchKind = useCoreEditorStore(s => s.switchKind)
  const xrayProfile = useCoreEditorStore(s => s.xrayProfile)
  const wgDraft = useCoreEditorStore(s => s.wgDraft)
  const xrayImportWarnings = useCoreEditorStore(s => s.xrayImportWarnings)
  const activeSection = useCoreEditorStore(s => s.activeSection)

  const [pendingKind, setPendingKind] = useState<CoreKind | null>(null)
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  const handlePresetPendingChange = useCallback((busy: boolean) => {
    savingRef.current = busy
    setSaving(busy)
  }, [])
  const [nameSubmitAttempted, setNameSubmitAttempted] = useState(false)
  const [headerAddPulse, setHeaderAddPulse] = useState<SectionHeaderAddPulse>({ target: '', n: 0 })
  const [headerAddEpoch, setHeaderAddEpoch] = useState(0)

  /** Lets list sections ignore a stale pulse after the user switches tabs (see useSectionHeaderAddPulseEffect). */
  useLayoutEffect(() => {
    setHeaderAddEpoch(e => e + 1)
  }, [activeSection, kind])

  const createMutation = useCreateCoreConfig()
  const modifyMutation = useModifyCoreConfig()

  useEffect(() => {
    return () => {
      reset()
    }
  }, [reset])

  // The route is keyed by coreId. Search-only navigation must not recreate
  // a new document and silently destroy its already edited fields.
  useEffect(() => {
    const state = useCoreEditorStore.getState()
    if (isNew && (!state.hydrated || !state.isNew)) {
      initNew(searchParams.get('kind') === 'wg' ? 'wg' : 'xray')
    }
  }, [isNew, initNew, searchParams])

  const serverFingerprint = useMemo(() => validId && coreData ? coreServerFingerprint(coreData) : null, [validId, coreData])
  const unsupportedType = !!coreData && !isSupportedCoreEditorKind(coreData.type)
  const refetchDecision = serverFingerprint === null ? 'unchanged' : classifyCoreRefetch(serverBaseline, serverFingerprint, hasActualChanges)
  const remoteConflict = !isNew && hydrated && refetchDecision === 'conflict'
  const readFailed = !isNew && isError

  useEffect(() => {
    if (isNew || !validId || !coreData || unsupportedType || isError || savingRef.current) return
    const state = useCoreEditorStore.getState()
    if (state.coreId !== coreData.id || !state.hydrated) {
      initFromCore(coreData)
      return
    }
    if (!selectCoreEditorHasActualChanges(state) && state.serverHydratedFingerprint !== serverFingerprint) {
      initFromCore(coreData, { preserveNavigation: true })
    }
  }, [isNew, validId, coreData, serverFingerprint, initFromCore, unsupportedType, isError, hasActualChanges, saving])

  const blocker = useBlocker(useCallback<BlockerFunction>(({ currentLocation, nextLocation }) =>
    shouldBlockCoreNavigation(currentLocation.pathname, nextLocation.pathname,
      selectCoreEditorHasActualChanges(useCoreEditorStore.getState()), savingRef.current), []))
  useBeforeUnload(useCallback(event => {
    if (savingRef.current || selectCoreEditorHasActualChanges(useCoreEditorStore.getState())) {
      event.preventDefault()
      event.returnValue = ''
    }
  }, []))

  const applyKind = useCallback((next: CoreKind) => {
    switchKind(next)
    if (isNew) {
      setSearchParams(previous => {
        const params = new URLSearchParams(previous)
        if (next === 'wg') params.set('kind', 'wg')
        else params.delete('kind')
        return params
      }, { replace: true })
    }
    setPendingKind(null)
  }, [isNew, setSearchParams, switchKind])

  const xrayPersistValidationItems = useXrayPersistValidationItems()

  const preSaveIssues = useMemo((): ValidationListItem[] => {
    if (!hydrated) return []
    if (kind === 'wg' && wgDraft) {
      const r = getWireGuardPersistConfig(wgDraft)
      if (!r.ok && 'draftIssues' in r) {
        return (r.draftIssues ?? []).map(issue => ({ source: 'wireguard' as const, issue }))
      }
      if (!r.ok && 'kitIssues' in r) {
        return r.kitIssues.map(issue => ({ source: 'core-kit' as const, issue }))
      }
    }
    if (kind === 'xray' && xrayProfile) return xrayPersistValidationItems
    return []
  }, [hydrated, kind, wgDraft, xrayProfile, xrayPersistValidationItems])

  const handleBack = useCallback(() => navigate('/nodes/cores'), [navigate])
  const handleDiscard = useCallback(() => {
    discardDraft()
    setRestartNodes(false)
    if (isNew) {
      const currentKind = useCoreEditorStore.getState().kind
      setSearchParams(previous => {
        const params = new URLSearchParams(previous)
        if (currentKind === 'wg') params.set('kind', 'wg')
        else params.delete('kind')
        return params
      }, { replace: true })
    }
  }, [discardDraft, isNew, setSearchParams, setRestartNodes])
  const hasValidationErrors = filterValidationListBlockingErrors(preSaveIssues).length > 0
  const saveBlocked = rawPending || readFailed || remoteConflict || unsupportedType || (!isNew && isFetching) || hasValidationErrors

  const handleSave = useCallback(async () => {
    if (savingRef.current || saveBlocked) return
    const state = useCoreEditorStore.getState()
    if (state.monacoDirty || state.rawSectionPending || !state.hydrated) return
    const name = state.coreName.trim()
    if (!name) {
      setNameSubmitAttempted(true)
      toast.error(t('coreConfigModal.nameRequired', { defaultValue: 'Core name is required' }))
      return
    }
    setNameSubmitAttempted(false)
    savingRef.current = true
    setSaving(true)
    try {
      // Re-read the current server document before an update. This catches
      // already-observed concurrent changes; the API does not provide CAS.
      if (!isNew) {
        if (!validId) return
        const fresh = await refetch({ throwOnError: true })
        if (!fresh.data || coreServerFingerprint(fresh.data) !== state.serverHydratedFingerprint) {
          toast.error(t('coreEditor.session.serverChanged'))
          return
        }
      }

      let config: Record<string, unknown>
      if (state.kind === 'wg' && state.wgDraft) {
        const result = getWireGuardPersistConfig(state.wgDraft)
        if (!result.ok) {
          const issues = ('draftIssues' in result ? result.draftIssues : result.kitIssues) ?? []
          const firstIssue = issues[0]
          toast.error(firstIssue ? `${firstIssue.path}: ${firstIssue.message}` : t('coreEditor.validationErrors'))
          return
        }
        config = result.config
      } else if (state.kind === 'xray' && state.xrayProfile) {
        config = profileToPersistedConfig(state.xrayProfile)
      } else {
        return
      }
      const data = {
        name,
        type: state.kind,
        config,
        exclude_inbound_tags: state.kind === 'xray' ? state.excludeInboundTags : [],
        fallbacks_inbound_tags: state.kind === 'xray' ? state.fallbacksInboundTags : [],
      }
      const result = isNew
        ? await createMutation.mutateAsync({ data })
        : await modifyMutation.mutateAsync({ coreId: numericId, data, params: { restart_nodes: state.restartNodes } })

      // The submitted editor is inert during the request. Hydrate the actual
      // API response (including server-projected managed fields), not a
      // snapshot of whatever happens to be in the local draft after saving.
      queryClient.setQueryData(getGetCoreConfigQueryKey(result.id), result)
      if (isNew) useCoreEditorStore.getState().markClean()
      else initFromCore(result, { preserveNavigation: true })
      setRestartNodes(false)
      toast.success(t(isNew ? 'coreConfigModal.createSuccess' : 'coreConfigModal.editSuccess', { name }))
      void queryClient.invalidateQueries({ queryKey: ['/api/cores'] })
      void queryClient.invalidateQueries({ queryKey: ['/api/cores/simple'] })
      if (isNew) {
        savingRef.current = false
        await navigate(`/nodes/cores/${result.id}`, { replace: true })
      } else {
        void queryClient.invalidateQueries({ queryKey: getGetCoreConfigQueryKey(numericId) })
      }
    } catch (e: unknown) {
      const err = e as { data?: { detail?: unknown }; response?: { _data?: { detail?: unknown }; data?: { detail?: unknown } }; message?: string }
      const detail = err?.data?.detail ?? err?.response?._data?.detail ?? err?.response?.data?.detail
      const msg = typeof detail === 'string' ? detail : detail ? JSON.stringify(detail) : (err?.message ?? String(e))
      toast.error(msg)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [saveBlocked, isNew, validId, numericId, refetch, createMutation, modifyMutation, initFromCore, setRestartNodes, navigate, t])

  const nameRequiredMessage = t('coreConfigModal.nameRequired', { defaultValue: 'Core name is required' })
  const showNameRequired = nameSubmitAttempted && coreName.trim() === ''
  const canSaveCore = hydrated && (isNew || hasActualChanges) && !saveBlocked

  const header = (
    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn('mt-0.5 h-11 w-11 shrink-0 sm:mt-0', dir === 'rtl' && 'rotate-180')}
          onClick={handleBack}
          aria-label={t('back', { defaultValue: 'Back' })}
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="grid max-w-2xl grid-cols-[1fr_auto] items-center gap-2 sm:gap-3">
            <Input
              value={coreName}
              onChange={e => {
                const nextName = e.target.value
                setCoreName(nextName)
                if (nextName.trim()) setNameSubmitAttempted(false)
              }}
              isError={showNameRequired}
              className="h-10 font-medium"
              placeholder={showNameRequired ? nameRequiredMessage : t('coreConfigModal.namePlaceholder', { defaultValue: 'Core name' })}
              aria-label={t('coreConfigModal.namePlaceholder')}
              aria-invalid={showNameRequired}
            />
            <Select
              value={kind === 'wg' ? 'wg' : 'xray'}
              disabled={saving}
              onValueChange={value => {
                const nextKind = value === 'wg' ? 'wg' : 'xray'
                if (nextKind === kind) return
                if (!isNew || hasActualChanges) setPendingKind(nextKind)
                else applyKind(nextKind)
              }}
            >
              <SelectTrigger className="h-10 w-28 shrink-0 px-2 sm:w-[180px] sm:px-3" aria-label={t('coreConfigModal.backendType', { defaultValue: 'Backend type' })}>
                <SelectValue placeholder={t('coreConfigModal.backendType', { defaultValue: 'Type' })} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="xray">Xray</SelectItem>
                <SelectItem value="wg">AmneziaWG / WireGuard</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {kind === 'xray' && xrayImportWarnings.length > 0 && (
            <Alert>
              <AlertTitle>{t('coreEditor.importWarnings', { defaultValue: 'Import notes' })}</AlertTitle>
              <AlertDescription>
                <ul className="list-inside list-disc text-sm">
                  {xrayImportWarnings.slice(0, 6).map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        </div>
      </div>
    </div>
  )

  const sectionHeaderConfig = useMemo(() => {
    if (kind === 'wg') {
      const section = activeSection as WgCoreSection
      return {
        inbounds: {
          title: 'coreEditor.section.inbounds',
          description: 'coreEditor.sectionDesc.wgInterface',
        },
        advanced: {
          title: 'coreEditor.section.advanced',
          description: 'coreEditor.sectionDesc.advanced',
        },
      }[section]
    }

    const section = activeSection as XrayCoreSection
    return {
      inbounds: {
        title: 'coreEditor.section.inbounds',
        description: 'coreEditor.sectionDesc.inbounds',
        buttonText: 'coreEditor.inbound.add',
      },
      outbounds: {
        title: 'coreEditor.section.outbounds',
        description: 'coreEditor.sectionDesc.outbounds',
        buttonText: 'coreEditor.outbound.add',
      },
      routing: {
        title: 'coreEditor.section.routing',
        description: 'coreEditor.sectionDesc.routing',
        buttonText: 'coreEditor.routing.addRule',
      },
      balancers: {
        title: 'coreEditor.section.balancers',
        description: 'coreEditor.sectionDesc.balancers',
        buttonText: 'coreEditor.balancer.add',
      },
      dns: {
        title: 'coreEditor.section.dns',
        description: 'coreEditor.sectionDesc.dns',
      },
      bindings: {
        title: 'coreEditor.section.bindings',
        description: 'coreEditor.sectionDesc.bindings',
      },
      presets: {
        title: 'coreEditor.section.presets',
        description: 'coreEditor.sectionDesc.presets',
      },
      api: {
        title: 'coreEditor.section.api',
        description: 'coreEditor.sectionDesc.api',
      },
      advanced: {
        title: 'coreEditor.section.advanced',
        description: 'coreEditor.sectionDesc.advanced',
      },
    }[section]
  }, [kind, activeSection])

  if (!isNew && validId && isLoading) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <CoreEditorLoadingSkeleton />
      </div>
    )
  }

  if (!isNew && validId && !hydrated && (isError || !coreData)) {
    return (
      <div className="space-y-4 py-8">
        <p role="alert" className="text-destructive text-sm">{t('coreEditor.loadFailed', { defaultValue: 'Could not load this core.' })}</p>
        <Button type="button" variant="outline" disabled={isFetching} onClick={() => { void refetch() }}>{t('nodes.infrastructure.refresh')}</Button>
        <Button type="button" variant="outline" onClick={handleBack}>
          {t('coreEditor.backToList', { defaultValue: 'Back to cores' })}
        </Button>
      </div>
    )
  }

  if (!isNew && !validId) {
    return (
      <div className="space-y-4 py-8">
        <p className="text-muted-foreground text-sm">{t('coreEditor.invalidId', { defaultValue: 'Invalid core id.' })}</p>
        <Button type="button" variant="outline" onClick={() => navigate('/nodes/cores')}>
          {t('coreEditor.backToList', { defaultValue: 'Back to cores' })}
        </Button>
      </div>
    )
  }

  if (unsupportedType && !hydrated) {
    return <div className="space-y-4 p-4">
      <Alert variant="destructive"><AlertDescription>{t('coreEditor.session.unsupportedType')}</AlertDescription></Alert>
      <Button variant="outline" onClick={handleBack}>{t('coreEditor.backToList')}</Button>
    </div>
  }

  if (!hydrated) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <CoreEditorLoadingSkeleton coreKind={coreData?.type === 'wg' ? 'wg' : 'xray'} />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col" inert={saving || undefined} aria-busy={saving}>
      <PersistValidationContext.Provider value={preSaveIssues}>
      <CoreEditorLayout
        header={header}
        sectionHeader={
          sectionHeaderConfig ? (
            <PageHeader
              title={sectionHeaderConfig.title}
              description={sectionHeaderConfig.description}
              className="flex-wrap gap-x-3 gap-y-2 py-2 sm:gap-3 sm:py-3"
              buttonText={sectionHeaderConfig.buttonText}
              onButtonClick={sectionHeaderConfig.buttonText ? () => setHeaderAddPulse(p => ({ target: String(activeSection), n: p.n + 1 })) : undefined}
            />
          ) : undefined
        }
        main={
          <div className="space-y-3">
            {(readFailed || remoteConflict || unsupportedType) && <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{t(unsupportedType ? 'coreEditor.session.unsupportedType' : remoteConflict ? 'coreEditor.session.serverChanged' : 'coreEditor.session.readFailed')}</span>
                {readFailed && <Button variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch() }}>{t('nodes.infrastructure.refresh')}</Button>}
              </AlertDescription>
            </Alert>}
            {rawPending && <Alert><AlertDescription>{t('coreEditor.session.rawPending')}</AlertDescription></Alert>}
            <CoreValidationOverview items={preSaveIssues} />
            {kind === 'wg' ? (activeSection === 'advanced' ? <XrayAdvancedSection /> : <WireGuardCoreForm />) : <XrayCoreEditor headerAddPulse={headerAddPulse} headerAddEpoch={headerAddEpoch}
              onPresetPendingChange={handlePresetPendingChange} />}
          </div>
        }
        dirty={hasActualChanges}
        canSave={canSaveCore}
        saveLabel={isNew ? t('create', { defaultValue: 'Create' }) : undefined}
        onSave={handleSave}
        onDiscard={handleDiscard}
        onCancel={handleBack}
        saving={saving || createMutation.isPending || modifyMutation.isPending}
        showRestart={!isNew}
        restartNodes={restartNodes}
        onRestartChange={setRestartNodes}
      />
      </PersistValidationContext.Provider>
      </div>
      <AlertDialog open={blocker.state === 'blocked'} onOpenChange={open => { if (!open && blocker.state === 'blocked') blocker.reset() }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(saving ? 'coreEditor.session.savingTitle' : 'coreEditor.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t(saving ? 'coreEditor.session.savingDescription' : 'coreEditor.discardDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('coreEditor.session.stay')}</AlertDialogCancel>
            {!saving && <AlertDialogAction variant="destructive" onClick={event => {
              event.preventDefault()
              if (blocker.state === 'blocked' && !savingRef.current) blocker.proceed()
            }}>{t('coreEditor.leave')}</AlertDialogAction>}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={pendingKind !== null} onOpenChange={open => { if (!open) setPendingKind(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('coreEditor.session.changeKindTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('coreEditor.session.changeKindDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { if (pendingKind) applyKind(pendingKind) }}>{t('coreEditor.session.changeKind')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

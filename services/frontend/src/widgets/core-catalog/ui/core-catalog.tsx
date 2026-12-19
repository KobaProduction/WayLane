import { useCallback, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router'
import Cores from './cores-list'
import { useDeleteCoreConfig, useCreateCoreConfig, type CoreResponse, type CoreResponseList } from '@/shared/api/generated'
import { $fetch } from '@/shared/api/http'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { LoaderButton } from '@/shared/ui/loader-button'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import BlazeCoreSavedCatalog from './blazecore-saved-catalog'
import LegacyCoreCatalog from './legacy-core-catalog'
import { CORE_CONFIGURATIONS_PATH, configurationCatalogState, isSavedBlazeCoreId, numericCoreEngine } from '@/entities/core-config'
import { activeCatalogEngines, catalogEngine, type ActiveCatalogEngine, type CatalogEngine } from '../model/catalog-engines'
import { Button } from '@/shared/ui/button'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { translateHtml } from '@/shared/lib/html-translation'

type Translate = ReturnType<typeof useTranslation>['t']
type Cache = ReturnType<typeof useQueryClient>
type CoreTarget = { name: string; id: number }

function invalidateCoreCatalog(cache: Cache) {
  void cache.invalidateQueries({ queryKey: ['/api/cores'] })
  void cache.invalidateQueries({ queryKey: ['/api/cores/simple'] })
}

function useCatalogDuplication(cores: CoreResponse[], canDuplicate: boolean) {
  const operation = useCreateCoreConfig()
  const cache = useQueryClient()
  const { t } = useTranslation()
  return useCallback((coreId: string | number) => {
    if (!canDuplicate) return
    const core = cores.find(item => item.id === Number(coreId))
    if (!core) { toast.error(t('settings.cores.coreNotFound')); return }
    const { id: _sourceId, ...source } = core
    operation.mutate({ data: { ...source, name: core.name + ' (Copy)' } }, {
      onSuccess: () => { toast.success(t('settings.cores.duplicateSuccess', { name: core.name })); invalidateCoreCatalog(cache) },
      onError: error => { toast.error(error.message || t('settings.cores.duplicateFailed', { name: core.name })) },
    })
  }, [cores, canDuplicate, operation, cache, t])
}

function deletionError(reason: unknown, fallback: string) {
  const error = reason as { response?: { _data?: any; data?: any }; data?: any; message?: string } | null
  const response = error?.response?._data || error?.response?.data || error?.data
  if (typeof response?.detail === 'string') return response.detail || error?.message || fallback
  if (Array.isArray(response?.detail) && response.detail.length > 0) return response.detail[0]?.msg || response.detail[0] || fallback
  return response?.detail ? fallback : error?.message || fallback
}

function requestDeleteCore(target: CoreTarget, operation: ReturnType<typeof useDeleteCoreConfig>, cache: Cache, t: Translate, close: () => void) {
  const name = 'Core ' + target.name
  operation.mutate({ coreId: target.id, params: { restart_nodes: true } }, {
    onSuccess: () => {
      toast.success(t('settings.cores.deleteSuccess', { name }))
      close()
      invalidateCoreCatalog(cache)
    },
    onError: error => {
      toast.error(deletionError(error, t('settings.cores.deleteFailed', { name })))
      close()
    },
  })
}

function useCatalogDeletion(cores: CoreResponse[], canDelete: boolean) {
  const operation = useDeleteCoreConfig()
  const cache = useQueryClient()
  const { t } = useTranslation()
  const [target, setTarget] = useState<CoreTarget | null>(null)
  const close = useCallback(() => setTarget(null), [])
  const open = useCallback((name: string, id: number) => {
    if (canDelete) setTarget({ name, id })
  }, [canDelete])
  const ready = canDelete && !!target && cores.some(core => core.id === target.id) && !operation.isPending
  function confirm() {
    if (ready && target?.name) requestDeleteCore(target, operation, cache, t, close)
  }
  return { target, ready, close, open, confirm, pending: operation.isPending }
}

function CatalogDeleteDialog({ deletion }: { deletion: ReturnType<typeof useCatalogDeletion> }) {
  const { t } = useTranslation()
  const { target, close, confirm, pending, ready } = deletion
  return <AlertDialog open={target !== null} onOpenChange={close}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle className="flex items-center gap-2">
          <AlertTriangle className="text-destructive h-5 w-5" />
          {t('settings.cores.delete')}
        </AlertDialogTitle>
        <AlertDialogDescription>
          <span dangerouslySetInnerHTML={{ __html: translateHtml(t, 'core.deleteConfirm', { name: target?.name ?? null }) }} />
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel onClick={close} disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <LoaderButton variant="destructive" onClick={confirm} disabled={!ready} isLoading={pending} loadingText={t('removing')}>
          {t('delete')}
        </LoaderButton>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}


function catalogRedirect(engine: CatalogEngine, query: URLSearchParams) {
  const config = query.get('config')
  if (engine === 'blazecore' && config && isSavedBlazeCoreId(config)) {
    const next = new URLSearchParams(query)
    next.delete('config')
    next.set('engine', 'blazecore')
    return CORE_CONFIGURATIONS_PATH + '/' + encodeURIComponent(config) + '?' + next.toString()
  }
  if (engine === 'legacy' && query.get('engine') !== 'legacy') {
    const next = new URLSearchParams(query)
    next.set('engine', 'legacy')
    return CORE_CONFIGURATIONS_PATH + '?' + next.toString()
  }
  return query.get('presets') ? '/nodes/presets' : null
}

function useCatalogEngine() {
  const [searchParams, setSearchParams] = useSearchParams()
  const engine = catalogEngine(searchParams.get('engine') ?? searchParams.get('kind'))
  function setEngine(nextEngine: CatalogEngine) {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous)
      next.delete('kind')
      next.delete('config')
      if (nextEngine === 'xray') next.delete('engine')
      else next.set('engine', nextEngine)
      return next
    })
  }
  return { engine, setEngine, redirect: catalogRedirect(engine, searchParams) }
}

function NumericCoreCatalog() {
  const { admin } = useAdmin()
  const canCreate = hasPermission(admin, 'cores', 'create')
  const canUpdate = hasPermission(admin, 'cores', 'update')
  const canDelete = hasPermission(admin, 'cores', 'delete')
  const { data: coresData, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ['/api/cores', { type: 'xray' }],
    queryFn: () => $fetch<CoreResponseList>('/api/cores', { query: { type: 'xray' } }),
  })
  const catalogState = configurationCatalogState({ isPending, isError, hasData: !!coresData })
  const cores = coresData?.cores?.filter(item => numericCoreEngine(item.type) === 'xray') ?? []
  const duplicate = useCatalogDuplication(cores, canCreate && catalogState === 'ready')
  const deletion = useCatalogDeletion(cores, canDelete && catalogState === 'ready')
  return <>
    <Cores cores={cores} catalogState={catalogState} isFetching={isFetching} onRefresh={() => { void refetch() }}
      onDuplicateCore={canCreate ? duplicate : undefined} onDeleteCore={canDelete ? deletion.open : undefined}
      canCreate={canCreate} canUpdate={canUpdate} canDelete={canDelete} />
    <CatalogDeleteDialog deletion={deletion} />
  </>
}

function EnginePicker({ engine, select }: { engine: CatalogEngine; select: (engine: ActiveCatalogEngine) => void }) {
  const { t } = useTranslation()
  const labels: Record<ActiveCatalogEngine, string> = { xray: 'Xray', blazecore: 'BlazeCore' }
  return <div role="group" aria-label={t('nodes.infrastructure.catalogEngineNav', { defaultValue: 'Core configuration types' })}
    className="flex flex-wrap gap-2 border-b pb-3">
    {activeCatalogEngines.map(id => <Button key={id} variant={engine === id ? 'default' : 'outline'} size="sm"
      aria-pressed={engine === id} onClick={() => select(id)}>{labels[id]}</Button>)}
  </div>
}

export default function CoresIndexPage() {
  const { engine, setEngine, redirect } = useCatalogEngine()
  if (redirect) return <Navigate to={redirect} replace />
  return <div className="flex flex-col gap-3 px-4">
    <EnginePicker engine={engine} select={setEngine} />
    {engine === 'blazecore' ? <BlazeCoreSavedCatalog /> : engine === 'legacy'
      ? <LegacyCoreCatalog /> : <NumericCoreCatalog />}
  </div>
}

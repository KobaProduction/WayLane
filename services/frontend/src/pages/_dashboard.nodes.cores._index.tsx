import { useCallback, useMemo, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router'
import Cores from '@/features/nodes/components/cores/cores-list'
import { configurationCatalogState } from '@/features/nodes/components/cores/configuration-catalog'
import { useGetAllCores, useDeleteCoreConfig, useCreateCoreConfig } from '@/service/api'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { LoaderButton } from '@/components/ui/loader-button'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import BlazeCoreSavedCatalog from '@/features/nodes/components/cores/blazecore-saved-catalog'
import { isSavedBlazeCoreId, savedBlazeCoreEditorUrl } from '@/features/nodes/components/cores/blazecore-catalog-utils'
import { Button } from '@/components/ui/button'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { translateHtml } from '@/utils/html-translation'

export default function CoresIndexPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const { admin } = useAdmin()
  const canCreateCores = hasPermission(admin, 'cores', 'create')
  const canUpdateCores = hasPermission(admin, 'cores', 'update')
  const canDeleteCores = hasPermission(admin, 'cores', 'delete')
  const { data: coresData, isPending, isError, isFetching, refetch } = useGetAllCores({})
  const catalogState = configurationCatalogState({ isPending, isError, hasData: !!coresData })
  const catalogReady = catalogState === 'ready'
  const queryClient = useQueryClient()
  const deleteCoreConfig = useDeleteCoreConfig()
  const createCoreMutation = useCreateCoreConfig()
  const { t } = useTranslation()
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [coreToDelete, setCoreToDelete] = useState<string | null>(null)
  const [coreIdToDelete, setCoreIdToDelete] = useState<number | null>(null)

  const handleDuplicateCore = useCallback(
    (coreId: string | number) => {
      if (!canCreateCores || !catalogReady) return

      const numericCoreId = Number(coreId)
      const coreToDuplicate = coresData?.cores?.find(core => core.id === numericCoreId)

      if (!coreToDuplicate) {
        toast.error(t('settings.cores.coreNotFound'))
        return
      }

      try {
        const newCore = {
          ...coreToDuplicate,
          id: undefined,
          name: `${coreToDuplicate.name} (Copy)`,
        }

        createCoreMutation.mutateAsync(
          {
            data: newCore,
          },
          {
            onSuccess: () => {
              toast.success(
                t('settings.cores.duplicateSuccess', {
                  name: coreToDuplicate.name,
                }),
              )
              queryClient.invalidateQueries({ queryKey: ['/api/cores'] })
              queryClient.invalidateQueries({ queryKey: ['/api/cores/simple'] })
            },
            onError: error => {
              toast.error(
                error.message ||
                  t('settings.cores.duplicateFailed', {
                    name: coreToDuplicate.name,
                  }),
              )
            },
          },
        )
      } catch {
        toast.error(
          t('settings.cores.duplicateFailed', {
            name: coreToDuplicate.name,
          }),
        )
      }
    },
    [canCreateCores, catalogReady, coresData?.cores, createCoreMutation, queryClient, t],
  )

  const handleDeleteCore = useCallback(
    (coreName: string, coreId: number) => {
      if (!canDeleteCores || !catalogReady) return
      setCoreToDelete(coreName)
      setCoreIdToDelete(coreId)
      setDeleteDialogOpen(true)
    },
    [canDeleteCores, catalogReady],
  )

  const confirmDeleteCore = useCallback(() => {
    if (!canDeleteCores || !catalogReady || !coreToDelete || coreIdToDelete === null || deleteCoreConfig.isPending || !coresData?.cores?.some(core => core.id === coreIdToDelete)) return

    deleteCoreConfig.mutate(
      {
        coreId: coreIdToDelete,
        params: { restart_nodes: true },
      },
      {
        onSuccess: () => {
          toast.success(
            t('settings.cores.deleteSuccess', {
              name: `Core ${coreToDelete}`,
            }),
          )
          setDeleteDialogOpen(false)
          setCoreToDelete(null)
          setCoreIdToDelete(null)
          queryClient.invalidateQueries({ queryKey: ['/api/cores'] })
          queryClient.invalidateQueries({ queryKey: ['/api/cores/simple'] })
        },
        onError: (error: any) => {
          let errorMessage = t('settings.cores.deleteFailed', {
            name: `Core ${coreToDelete}`,
          })

          const responseData = error?.response?._data || error?.response?.data || error?.data
          if (responseData?.detail) {
            if (typeof responseData.detail === 'string') {
              errorMessage = responseData.detail
            } else if (Array.isArray(responseData.detail) && responseData.detail.length > 0) {
              errorMessage = responseData.detail[0]?.msg || responseData.detail[0] || errorMessage
            }
          } else if (error?.message) {
            errorMessage = error.message
          }

          toast.error(errorMessage)
          setDeleteDialogOpen(false)
          setCoreToDelete(null)
        },
      },
    )
  }, [canDeleteCores, catalogReady, coresData?.cores, coreToDelete, coreIdToDelete, deleteCoreConfig, queryClient, t])

  const handleDeleteDialogClose = useCallback(() => {
    setDeleteDialogOpen(false)
    setCoreToDelete(null)
    setCoreIdToDelete(null)
  }, [])

  const cores = useMemo(() => coresData?.cores ?? [], [coresData?.cores])

  const selectedEngine = searchParams.get('engine') === 'blazecore' ? 'blazecore' : 'xray'
  const setEngine = (engine: 'xray' | 'blazecore') => {
    const next = new URLSearchParams(searchParams)
    if (engine === 'blazecore') next.set('engine', 'blazecore')
    else next.delete('engine')
    setSearchParams(next)
  }
  const oldBlazeDocument = searchParams.get('config')
  if (selectedEngine === 'blazecore' && oldBlazeDocument && isSavedBlazeCoreId(oldBlazeDocument)) {
    return <Navigate to={savedBlazeCoreEditorUrl(oldBlazeDocument)} replace />
  }
  const oldPresetParam = searchParams.get('presets')
  if (oldPresetParam) {
    const kind = ['reality', 'vless', 'routing'].includes(oldPresetParam) ? oldPresetParam : 'reality'
    return <Navigate to={`/nodes/presets?kind=${kind}`} replace />
  }

  return (
    <div className="flex flex-col gap-3 px-4">
      <div role="group" aria-label="Тип VPN-конфигураций" className="flex gap-2 border-b pb-3">
        <Button variant={selectedEngine === 'xray' ? 'default' : 'outline'} size="sm"
          aria-pressed={selectedEngine === 'xray'} onClick={() => setEngine('xray')}>Xray и существующие конфигурации</Button>
        <Button variant={selectedEngine === 'blazecore' ? 'default' : 'outline'} size="sm"
          aria-pressed={selectedEngine === 'blazecore'} onClick={() => setEngine('blazecore')}>BlazeCore</Button>
      </div>
      {selectedEngine === 'blazecore' ? <BlazeCoreSavedCatalog /> : <>
      <Cores
        cores={cores}
        catalogState={catalogState}
        isFetching={isFetching}
        onRefresh={() => { void refetch() }}
        onDuplicateCore={canCreateCores ? handleDuplicateCore : undefined}
        onDeleteCore={canDeleteCores ? handleDeleteCore : undefined}
        canCreate={canCreateCores}
        canUpdate={canUpdateCores}
        canDelete={canDeleteCores}
      />

      </>}
      <AlertDialog open={deleteDialogOpen} onOpenChange={handleDeleteDialogClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="text-destructive h-5 w-5" />
              {t('settings.cores.delete')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <span dangerouslySetInnerHTML={{ __html: translateHtml(t, 'core.deleteConfirm', { name: coreToDelete }) }} />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleDeleteDialogClose} disabled={deleteCoreConfig.isPending}>
              {t('cancel')}
            </AlertDialogCancel>
            <LoaderButton variant="destructive" onClick={confirmDeleteCore} disabled={deleteCoreConfig.isPending || !catalogReady || !cores.some(core => core.id === coreIdToDelete)} isLoading={deleteCoreConfig.isPending} loadingText={t('removing')}>
              {t('delete')}
            </LoaderButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

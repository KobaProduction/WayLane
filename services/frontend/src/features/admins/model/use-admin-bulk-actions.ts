import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { useBulkDeleteAdmins, useBulkDisableAdmins, useBulkEnableAdmins, useBulkResetAdminsUsage } from '@/shared/api/generated'

interface BulkAdminActionsOptions {
  selectedAdminIds: number[]
  selectedEnableEligibleIds: number[]
  selectedDisableEligibleIds: number[]
  onComplete: () => void
}

const bulkCopy = {
  delete: {
    success: 'admins.bulkDeleteSuccess', done: '{{count}} admins deleted successfully.',
    failed: 'admins.bulkDeleteFailed', problem: 'Failed to delete selected admins.',
  },
  reset: {
    success: 'admins.bulkResetSuccess', done: 'Usage reset for {{count}} admins.',
    failed: 'admins.bulkResetFailed', problem: 'Failed to reset usage for selected admins.',
  },
  disable: {
    success: 'admins.bulkDisableSuccess', done: '{{count}} admins disabled successfully.',
    failed: 'admins.bulkDisableFailed', problem: 'Failed to disable selected admins.',
  },
  enable: {
    success: 'admins.bulkEnableSuccess', done: '{{count}} admins enabled successfully.',
    failed: 'admins.bulkEnableFailed', problem: 'Failed to enable selected admins.',
  },
} as const

type BulkAdminRequest = (args: { data: { ids: number[] } }) => Promise<{ count: number }>

function bulkAdminHandler(
  action: keyof typeof bulkCopy, ids: number[], request: BulkAdminRequest,
  t: TFunction, complete: () => void,
) {
  return async () => {
    if (!ids.length) return
    const copy = bulkCopy[action]
    try {
      const response = await request({ data: { ids } })
      toast.success(t('success', { defaultValue: 'Success' }), {
        description: t(copy.success, { count: response.count, defaultValue: copy.done }),
      })
      complete()
    } catch (error: any) {
      toast.error(t('error', { defaultValue: 'Error' }), {
        description: error?.data?.detail || error?.message || t(copy.failed, { defaultValue: copy.problem }),
      })
    }
  }
}

function useBulkAdminMutations() {
  const bulkDeleteAdminsMutation = useBulkDeleteAdmins()
  const bulkResetAdminsUsageMutation = useBulkResetAdminsUsage()
  const bulkDisableAdminsMutation = useBulkDisableAdmins()
  const bulkEnableAdminsMutation = useBulkEnableAdmins()
  return { bulkDeleteAdminsMutation, bulkResetAdminsUsageMutation, bulkDisableAdminsMutation, bulkEnableAdminsMutation }
}

export function useAdminBulkActions(options: BulkAdminActionsOptions) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const mutations = useBulkAdminMutations()
  const complete = useCallback(() => {
    options.onComplete()
    void queryClient.invalidateQueries({ queryKey: ['/api/admins'] })
    void queryClient.invalidateQueries({ queryKey: ['waylane-product-subscriptions'] })
  }, [options.onComplete, queryClient])
  return {
    ...mutations,
    handleBulkDelete: bulkAdminHandler('delete', options.selectedAdminIds, mutations.bulkDeleteAdminsMutation.mutateAsync, t, complete),
    handleBulkResetUsage: bulkAdminHandler('reset', options.selectedAdminIds, mutations.bulkResetAdminsUsageMutation.mutateAsync, t, complete),
    handleBulkDisable: bulkAdminHandler('disable', options.selectedDisableEligibleIds, mutations.bulkDisableAdminsMutation.mutateAsync, t, complete),
    handleBulkEnable: bulkAdminHandler('enable', options.selectedEnableEligibleIds, mutations.bulkEnableAdminsMutation.mutateAsync, t, complete),
  }
}

import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { useBulkDeleteAdmins, useBulkDisableAdmins, useBulkEnableAdmins, useBulkResetAdminsUsage } from '@/shared/api/generated'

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
  action: keyof typeof bulkCopy, request: BulkAdminRequest,
  t: TFunction, complete: () => void,
) {
  return async (ids: number[]) => {
    if (!ids.length) return
    const copy = bulkCopy[action]
    try {
      const response = await request({ data: { ids } })
      reportBulkResult(t, copy, response.count, ids.length)
      complete()
    } catch (error: any) {
      toast.error(t('error', { defaultValue: 'Error' }), {
        description: error?.data?.detail || error?.message || t(copy.failed, { defaultValue: copy.problem }),
      })
    }
  }
}

function reportBulkResult(t: TFunction, copy: (typeof bulkCopy)[keyof typeof bulkCopy], applied: number, requested: number) {
  const description = t(copy.success, { count: applied, defaultValue: copy.done })
  if (applied < requested) {
    toast.info(t('admins.bulkAppliedPartial', { count: applied, requested }), { description })
  } else {
    toast.success(t('success', { defaultValue: 'Success' }), { description })
  }
}

function useBulkAdminMutations() {
  const bulkDeleteAdminsMutation = useBulkDeleteAdmins()
  const bulkResetAdminsUsageMutation = useBulkResetAdminsUsage()
  const bulkDisableAdminsMutation = useBulkDisableAdmins()
  const bulkEnableAdminsMutation = useBulkEnableAdmins()
  return { bulkDeleteAdminsMutation, bulkResetAdminsUsageMutation, bulkDisableAdminsMutation, bulkEnableAdminsMutation }
}

export function useAdminBulkActions(onComplete: () => void) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const mutations = useBulkAdminMutations()
  const complete = useCallback(() => {
    onComplete()
    void queryClient.invalidateQueries({ queryKey: ['/api/admins'] })
    void queryClient.invalidateQueries({ queryKey: ['waylane-product-subscriptions'] })
  }, [onComplete, queryClient])
  return {
    delete: describeAdminBulkRequest('delete', mutations.bulkDeleteAdminsMutation, t, complete),
    reset: describeAdminBulkRequest('reset', mutations.bulkResetAdminsUsageMutation, t, complete),
    disable: describeAdminBulkRequest('disable', mutations.bulkDisableAdminsMutation, t, complete),
    enable: describeAdminBulkRequest('enable', mutations.bulkEnableAdminsMutation, t, complete),
  }
}

function describeAdminBulkRequest(
  action: keyof typeof bulkCopy, mutation: { mutateAsync: BulkAdminRequest; isPending: boolean },
  t: TFunction, complete: () => void,
) {
  return { run: bulkAdminHandler(action, mutation.mutateAsync, t, complete), pending: mutation.isPending }
}

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { TFunction } from 'i18next'
import { bulkDisableHosts, bulkEnableHosts, type BaseHost, removeHost } from '@/shared/api/generated'

interface HostMenuOptions {
  host: BaseHost
  canUpdate: boolean
  onDataChanged?: () => void
}

function notifyStatusChanged(host: BaseHost, t: TFunction) {
  const action = host.is_disabled ? 'enabled' : 'disabled'
  toast.success(t(host.is_disabled ? 'host.enableSuccess' : 'host.disableSuccess', {
    name: host.remark ?? '',
    defaultValue: 'Host "{name}" has been ' + action + ' successfully',
  }))
}

function notifyStatusError(host: BaseHost, t: TFunction) {
  const action = host.is_disabled ? 'enable' : 'disable'
  toast.error(t(host.is_disabled ? 'host.enableFailed' : 'host.disableFailed', {
    name: host.remark ?? '',
    defaultValue: 'Failed to ' + action + ' host "{name}"',
  }))
}

function bindToggleStatus({ host, canUpdate, onDataChanged }: HostMenuOptions, t: TFunction) {
  return async () => {
    if (!canUpdate || !host.id) return
    try {
      const change = host.is_disabled ? bulkEnableHosts : bulkDisableHosts
      await change({ ids: [host.id] })
      notifyStatusChanged(host, t)
      onDataChanged?.()
    } catch {
      notifyStatusError(host, t)
    }
  }
}

function notifyDeleteError(host: BaseHost, t: TFunction, error: any) {
  // The API explains a refused delete, e.g. a download host that other hosts still use.
  toast.error(t('deleteHost.deleteFailed', {
    name: host.remark ?? '',
    defaultValue: 'Failed to remove host "{name}"',
  }), { description: error?.data?.detail })
}

function bindConfirmDelete({ host, canUpdate, onDataChanged }: HostMenuOptions, t: TFunction, close: () => void) {
  return async () => {
    if (!canUpdate || !host.id) return
    try {
      await removeHost(host.id)
      toast.success(t('deleteHost.deleteSuccess', {
        name: host.remark ?? '',
        defaultValue: 'Host "{name}" removed successfully',
      }))
      close()
      onDataChanged?.()
    } catch (error) {
      notifyDeleteError(host, t, error)
    }
  }
}

export function useHostMenuActions(options: HostMenuOptions) {
  const { t } = useTranslation()
  const [isDeleteDialogOpen, setDeleteDialogOpen] = useState(false)
  function handleDeleteClick(event: Event) {
    event.preventDefault()
    event.stopPropagation()
    setDeleteDialogOpen(true)
  }
  return {
    isDeleteDialogOpen,
    setDeleteDialogOpen,
    handleDeleteClick,
    handleConfirmDelete: bindConfirmDelete(options, t, () => setDeleteDialogOpen(false)),
    handleToggleStatus: bindToggleStatus(options, t),
  }
}

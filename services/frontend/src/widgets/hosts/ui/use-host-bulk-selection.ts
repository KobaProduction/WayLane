import { useState } from 'react'
import { useBulkDeleteHosts, useBulkDisableHosts, useBulkEnableHosts, type BaseHost } from '@/shared/api/generated'
import type { BulkActionItem } from '@/shared/ui/bulk-actions-bar'
import type { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Power, PowerOff, Trash2 } from 'lucide-react'
import { refreshHostsData } from './use-host-list-editor'

type Translate = ReturnType<typeof useTranslation>['t']
type BulkHostActionType = 'delete' | 'disable' | 'enable'
type BulkMutation = {
  mutateAsync: (request: { data: { ids: number[] } }) => Promise<{ count: number }>
  isPending: boolean
}

type BulkActionText = {
  titleKey: string
  title: string
  promptKey: string
  prompt: string
  successKey: string
  success: string
  failedKey: string
  failed: string
  icon: BulkActionItem['icon']
}

const bulkActionText: Record<BulkHostActionType, BulkActionText> = {
  delete: {
    titleKey: 'deleteHost.bulkDeleteTitle', title: 'Delete Selected Hosts',
    promptKey: 'deleteHost.bulkDeletePrompt', prompt: 'Are you sure you want to delete {{count}} selected hosts? This action cannot be undone.',
    successKey: 'deleteHost.bulkDeleteSuccess', success: '{{count}} hosts deleted successfully.',
    failedKey: 'deleteHost.bulkDeleteFailed', failed: 'Failed to delete selected hosts.',
    icon: Trash2,
  },
  disable: {
    titleKey: 'host.bulkDisableTitle', title: 'Disable Selected Hosts',
    promptKey: 'host.bulkDisablePrompt', prompt: 'Are you sure you want to disable {{count}} selected hosts?',
    successKey: 'host.bulkDisableSuccess', success: '{{count}} hosts disabled successfully.',
    failedKey: 'host.bulkDisableFailed', failed: 'Failed to disable selected hosts.',
    icon: PowerOff,
  },
  enable: {
    titleKey: 'host.bulkEnableTitle', title: 'Enable Selected Hosts',
    promptKey: 'host.bulkEnablePrompt', prompt: 'Are you sure you want to enable {{count}} selected hosts?',
    successKey: 'host.bulkEnableSuccess', success: '{{count}} hosts enabled successfully.',
    failedKey: 'host.bulkEnableFailed', failed: 'Failed to enable selected hosts.',
    icon: Power,
  },
}

function useHostBulkMutations() {
  const remove = useBulkDeleteHosts()
  const disable = useBulkDisableHosts()
  const enable = useBulkEnableHosts()
  return { delete: remove, disable, enable }
}

function selectedHostActionIds(hosts: BaseHost[] | undefined, selectedHostIds: number[]): Record<BulkHostActionType, number[]> {
  const selectedHosts = (hosts || []).filter(host => typeof host.id === 'number' && selectedHostIds.includes(host.id))
  return {
    delete: selectedHostIds,
    disable: selectedHosts.filter(host => !Boolean(host.is_disabled)).map(host => host.id as number),
    enable: selectedHosts.filter(host => Boolean(host.is_disabled)).map(host => host.id as number),
  }
}

function bulkActionErrorDescription(error: unknown, text: BulkActionText, t: Translate) {
  const payload = error as { data?: { detail?: string }; message?: string }
  return payload?.data?.detail || payload?.message || t(text.failedKey, { defaultValue: text.failed })
}

type BulkActionContext = {
  canUpdate: boolean
  ids: number[]
  mutation: BulkMutation
  action: BulkHostActionType
  t: Translate
  clearSelection: () => void
  closeDialog: () => void
}

async function submitBulkAction({ canUpdate, ids, mutation, action, t, clearSelection, closeDialog }: BulkActionContext) {
  if (!canUpdate || !ids.length) return
  const text = bulkActionText[action]

  try {
    const response = await mutation.mutateAsync({ data: { ids } })
    toast.success(t('success', { defaultValue: 'Success' }), {
      description: t(text.successKey, { count: response.count, defaultValue: text.success }),
    })
    clearSelection()
    closeDialog()
    await refreshHostsData()
  } catch (error) {
    toast.error(t('error', { defaultValue: 'Error' }), { description: bulkActionErrorDescription(error, text, t) })
  }
}

function hostBulkMenu(canUpdate: boolean, ids: Record<BulkHostActionType, number[]>, setBulkAction: (action: BulkHostActionType) => void, t: Translate): BulkActionItem[] {
  if (!canUpdate || !ids.delete.length) return []
  const actions: BulkHostActionType[] = ['delete', 'disable', 'enable']
  return actions.filter(action => ids[action].length > 0).map(action => ({
    key: action,
    label: t(action),
    icon: bulkActionText[action].icon,
    onClick: () => setBulkAction(action),
    ...(action === 'delete' ? { direct: true, destructive: true } : {}),
  }))
}

function hostBulkDialog(context: BulkActionContext) {
  const { action, t, ids, mutation } = context
  const text = bulkActionText[action]
  return {
    title: t(text.titleKey, { defaultValue: text.title }),
    description: t(text.promptKey, { count: ids.length, defaultValue: text.prompt }),
    actionLabel: t(action),
    onConfirm: () => submitBulkAction(context),
    isPending: mutation.isPending,
    destructive: action === 'delete' ? true : undefined,
  }
}

export function useHostBulkSelection(hosts: BaseHost[] | undefined, canUpdate: boolean, t: Translate) {
  const [selectedHostIds, setSelectedHostIds] = useState<number[]>([])
  const [bulkAction, setBulkAction] = useState<BulkHostActionType | null>(null)
  const mutations = useHostBulkMutations()
  const ids = selectedHostActionIds(hosts, selectedHostIds)
  const clearSelection = () => setSelectedHostIds([])
  const handleSelectionChange = (next: (number | string)[]) => setSelectedHostIds(next.map(id => Number(id)))
  const bulkActions = hostBulkMenu(canUpdate, ids, setBulkAction, t)
  const activeBulkActionConfig = bulkAction
    ? hostBulkDialog({ canUpdate, ids: ids[bulkAction], mutation: mutations[bulkAction], action: bulkAction, t, clearSelection, closeDialog: () => setBulkAction(null) })
    : null
  return { selectedHostIds, selectedCount: selectedHostIds.length, clearSelection, handleSelectionChange, bulkActions, bulkAction, setBulkAction, activeBulkActionConfig }
}

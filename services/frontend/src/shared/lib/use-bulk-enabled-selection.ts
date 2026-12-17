import { useState } from 'react'
import type { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

type BulkAction = 'delete' | 'enable' | 'disable'
type CopyEntry = readonly [key: string, defaultValue: string]
type BulkCopy = Record<BulkAction, { success: CopyEntry; failure: CopyEntry; title: CopyEntry; prompt: CopyEntry }>
type Mutation = { mutateAsync: (request: { data: { ids: number[] } }) => Promise<{ count: number }>; isPending: boolean }
type Translate = ReturnType<typeof useTranslation>['t']

interface BulkSelectionOptions<Row extends { id: number }> {
  rows: Row[]
  isDisabled: (row: Row) => boolean
  mutations: Record<BulkAction, Mutation>
  allowed: Record<BulkAction, boolean>
  copy: BulkCopy
  t: Translate
  refresh: () => void
}

export function eligibleBulkIds<Row extends { id: number }>(rows: Row[], selectedIds: number[], isDisabled: (row: Row) => boolean) {
  const selectedRows = rows.filter(row => selectedIds.includes(row.id))
  return {
    delete: selectedIds,
    enable: selectedRows.filter(row => isDisabled(row)).map(row => row.id),
    disable: selectedRows.filter(row => !isDisabled(row)).map(row => row.id),
  }
}

function reportFailure(t: Translate, [key, defaultValue]: CopyEntry, error: unknown) {
  const info = error as { data?: { detail?: string }; message?: string } | null
  toast.error(t('error', { defaultValue: 'Error' }), {
    description: info?.data?.detail || info?.message || t(key, { defaultValue }),
  })
}

async function confirmAction<Row extends { id: number }>(options: BulkSelectionOptions<Row>, action: BulkAction, ids: number[], clear: () => void) {
  const { allowed, copy, mutations, refresh, t } = options
  if (!allowed[action] || !ids.length) return
  const [key, defaultValue] = copy[action].success
  try {
    const { count } = await mutations[action].mutateAsync({ data: { ids } })
    toast.success(t('success', { defaultValue: 'Success' }), { description: t(key, { count, defaultValue }) })
    clear()
    refresh()
  } catch (error) {
    reportFailure(t, copy[action].failure, error)
  }
}

function actionDialog<Row extends { id: number }>(options: BulkSelectionOptions<Row>, action: BulkAction, ids: number[], clear: () => void) {
  const { copy, t, mutations } = options
  const { title, prompt } = copy[action]
  return {
    title: t(title[0], { defaultValue: title[1] }),
    description: t(prompt[0], { count: ids.length, defaultValue: prompt[1] }),
    actionLabel: t(action), isPending: mutations[action].isPending, destructive: action === 'delete',
    onConfirm: () => confirmAction(options, action, ids, clear),
  }
}

export function useBulkEnabledSelection<Row extends { id: number }>(options: BulkSelectionOptions<Row>) {
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [bulkAction, setBulkAction] = useState<BulkAction | null>(null)
  const ids = eligibleBulkIds(options.rows, selectedIds, options.isDisabled)
  const clearSelection = () => setSelectedIds([])
  const clear = () => {
    clearSelection()
    setBulkAction(null)
  }
  const activeBulkActionConfig = bulkAction ? actionDialog(options, bulkAction, ids[bulkAction], clear) : null
  const state = { activeBulkActionConfig, bulkAction, setBulkAction, clearSelection, selectedCount: selectedIds.length }
  return { selectedIds, setSelectedIds, state, eligibleCounts: { enable: ids.enable.length, disable: ids.disable.length } }
}

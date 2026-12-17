import { useMemo, useState } from 'react'
import type { TFunction } from 'i18next'
import { useNotificationPagination } from './use-notification-pagination'

export type ThresholdKind = 'days_left' | 'usage_percent'
export type ThresholdRow = { id: string; index: number; value: number }
export interface ThresholdProps {
  kind: ThresholdKind
  values: number[]
  onChange: (values: number[]) => void
}

function useThresholdEditor(days: boolean) {
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [detailRow, setDetailRow] = useState<ThresholdRow | null>(null)
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null)
  const [draftValue, setDraftValue] = useState(days ? '7' : '80')
  const [valueError, setValueError] = useState('')
  return {
    editorOpen, setEditorOpen, editingIndex, setEditingIndex, detailRow, setDetailRow,
    deleteIndex, setDeleteIndex, draftValue, setDraftValue, valueError, setValueError,
  }
}

type ThresholdEditor = ReturnType<typeof useThresholdEditor>

function thresholdCopy(kind: ThresholdKind, t: TFunction) {
  const days = kind === 'days_left'
  return {
    days, min: days ? 0 : 1, max: days ? 365 : 100,
    title: days ? t('settings.webhook.triggers.daysLeft.title') : t('settings.webhook.triggers.usagePercent.title'),
    description: days ? t('settings.webhook.triggers.daysLeft.description') : t('settings.webhook.triggers.usagePercent.description'),
    unit: days ? t('subscriptionAccess.ui.notifications.triggers.unitDays', { defaultValue: 'days before expiry' }) : '%',
  }
}

function openThresholdEditor(editor: ThresholdEditor, index: number | null, value: string) {
  editor.setEditingIndex(index)
  editor.setDraftValue(value)
  editor.setValueError('')
  if (index !== null) editor.setDetailRow(null)
  editor.setEditorOpen(true)
}

function thresholdManagement(editor: ThresholdEditor, props: ThresholdProps, min: number, days: boolean) {
  return {
    openCreate: () => openThresholdEditor(editor, null, days ? '7' : '80'),
    openEdit: (index: number) => openThresholdEditor(editor, index, String(props.values[index] ?? min)),
    removeValue: () => {
      if (editor.deleteIndex === null) return
      props.onChange(props.values.filter((_value, index) => index !== editor.deleteIndex))
      editor.setDeleteIndex(null)
    },
  }
}

function thresholdSave(editor: ThresholdEditor, props: ThresholdProps, limits: { min: number; max: number }, t: TFunction) {
  return () => {
    const { min, max } = limits
    const value = Number(editor.draftValue)
    if (!Number.isInteger(value) || value < min || value > max) {
      editor.setValueError(t('subscriptionAccess.ui.notifications.triggers.rangeError', { min, max, defaultValue: 'Enter a whole number between {{min}} and {{max}}.' }))
      return
    }
    if (props.values.some((existing, index) => index !== editor.editingIndex && existing === value)) {
      editor.setValueError(t('subscriptionAccess.ui.notifications.triggers.duplicate', { defaultValue: 'This threshold already exists.' }))
      return
    }
    const next = [...props.values]
    if (editor.editingIndex === null) next.push(value)
    else next[editor.editingIndex] = value
    props.onChange(next)
    editor.setEditorOpen(false)
  }
}

export function useThresholdCrud(props: ThresholdProps, t: TFunction) {
  const { values, kind } = props
  const copy = thresholdCopy(kind, t)
  const editor = useThresholdEditor(copy.days)
  const rows = useMemo<ThresholdRow[]>(() => values.map((value, index) => ({ id: `${index}-${value}`, value, index })), [values])
  const pagination = useNotificationPagination(rows)
  return {
    ...copy, ...editor, ...thresholdManagement(editor, props, copy.min, copy.days), pagination,
    saveValue: thresholdSave(editor, props, copy, t),
  }
}

export type ThresholdCrud = ReturnType<typeof useThresholdCrud>

import { useState } from 'react'
import { useFieldArray, useWatch } from 'react-hook-form'
import type { TFunction } from 'i18next'
import { z } from 'zod'
import type { WebhookSettingsFormInput } from './form'
import type { WebhookForm } from './use-webhook-settings'
import { useNotificationPagination } from './use-notification-pagination'

type WebhookInfo = NonNullable<WebhookSettingsFormInput['webhooks']>[number]
export type WebhookRow = WebhookInfo & { id: string; index: number }

function useDestinationEditor() {
  const [webhookEditorOpen, setWebhookEditorOpen] = useState(false)
  const [editingWebhookIndex, setEditingWebhookIndex] = useState<number | null>(null)
  const [detailWebhook, setDetailWebhook] = useState<WebhookRow | null>(null)
  const [deleteWebhookIndex, setDeleteWebhookIndex] = useState<number | null>(null)
  const [draftUrl, setDraftUrl] = useState('')
  const [draftSecret, setDraftSecret] = useState('')
  const [webhookError, setWebhookError] = useState('')
  return {
    webhookEditorOpen, setWebhookEditorOpen, editingWebhookIndex, setEditingWebhookIndex, detailWebhook, setDetailWebhook,
    deleteWebhookIndex, setDeleteWebhookIndex, draftUrl, setDraftUrl, draftSecret, setDraftSecret, webhookError, setWebhookError,
  }
}

type DestinationEditor = ReturnType<typeof useDestinationEditor>
type WebhookFields = ReturnType<typeof useWebhookListFields>

function useWebhookListFields(form: WebhookForm) {
  const array = useFieldArray({ control: form.control, name: 'webhooks' })
  const webhookValues = useWatch({ control: form.control, name: 'webhooks' }) || []
  const rows: WebhookRow[] = array.fields.map((field, index) => ({
    id: field.id, index, url: webhookValues[index]?.url ?? '', secret: webhookValues[index]?.secret ?? '',
  }))
  return { ...array, webhookValues, rows }
}

function openWebhookEditor(editor: DestinationEditor, index: number | null, url: string) {
  editor.setEditingWebhookIndex(index)
  editor.setDraftUrl(url)
  editor.setDraftSecret('')
  editor.setWebhookError('')
  if (index !== null) editor.setDetailWebhook(null)
  editor.setWebhookEditorOpen(true)
}

function webhookSaveHandler(editor: DestinationEditor, fields: WebhookFields, t: TFunction) {
  return () => {
    const { editingWebhookIndex: index, draftUrl, draftSecret } = editor
    const existing = index === null ? null : fields.webhookValues[index]
    const secret = draftSecret.trim() || existing?.secret || ''
    const parsed = z.object({
      url: z.string().url(t('validation.url', { defaultValue: 'Please enter a valid URL' })),
      secret: z.string().min(1, t('subscriptionAccess.ui.notifications.webhooks.secretRequired', { defaultValue: 'Secret is required.' })),
    }).safeParse({ url: draftUrl.trim(), secret })
    if (!parsed.success) {
      editor.setWebhookError(parsed.error.issues[0]?.message ?? t('validation.formHasErrors', { defaultValue: 'Please fix the form errors before submitting' }))
      return
    }
    if (index === null) fields.append(parsed.data)
    else fields.update(index, parsed.data)
    editor.setWebhookEditorOpen(false)
  }
}

function webhookManagement(editor: DestinationEditor, fields: WebhookFields) {
  return {
    openCreateWebhook: () => openWebhookEditor(editor, null, ''),
    openEditWebhook: (index: number) => {
      const webhook = fields.webhookValues[index]
      if (webhook) openWebhookEditor(editor, index, webhook.url)
    },
    removeWebhookFromDraft: () => {
      if (editor.deleteWebhookIndex === null) return
      fields.remove(editor.deleteWebhookIndex)
      editor.setDeleteWebhookIndex(null)
    },
  }
}

export function useWebhookDestinations(form: WebhookForm, t: TFunction) {
  const editor = useDestinationEditor()
  const fields = useWebhookListFields(form)
  const pagination = useNotificationPagination(fields.rows)
  return {
    ...editor, ...webhookManagement(editor, fields), pagination,
    saveWebhook: webhookSaveHandler(editor, fields, t),
  }
}

export type WebhookDestinations = ReturnType<typeof useWebhookDestinations>

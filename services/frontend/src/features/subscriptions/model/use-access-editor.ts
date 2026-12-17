import { useCallback, useEffect, useState } from 'react'
import { useBeforeUnload, useBlocker, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { zodResolver } from '@hookform/resolvers/zod'
import { useFieldArray, useForm, type FieldErrors } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useDeviceForm, type HwidSettingsFormInput } from '@/entities/hwid-policy'
import { $fetch } from '@/shared/api/http'
import { accessQueryKey, getSubscriptionAccess, saveSubscriptionAccess } from '../api/subscription-access'
import { accessBackupHwid, inspectAccessBackup } from './access-file'
import { accessFormDefaults, findOverlappingAccessRules, isCatchAllAccessPattern, subscriptionAccessPayload, toAccessFormValues } from './access-form-values'
import { changedFields, editorSnapshot } from './access-draft'
import { buildDefaultApplications } from './default-applications-catalog'
import { defaultSubscriptionRules, subscriptionSchema, type SubscriptionFormData, type SubscriptionFormInput, type SubscriptionRuleFormData } from './subscription-settings-schema'
import type { Translations } from './response-policy-contract'
import type { SubscriptionAccessSnapshot } from './subscription-access-contract'

type Text = ReturnType<typeof useTranslation>['t']
type Snapshot = SubscriptionAccessSnapshot

function useAccessDocument() {
  const query = useQuery({ queryKey: accessQueryKey, queryFn: getSubscriptionAccess, refetchOnWindowFocus: false })
  const catalog = useQuery({
    queryKey: [...accessQueryKey, 'presets'],
    queryFn: () => $fetch<Record<string, Translations>>('/api/subscription-access/presets'),
  })
  const [saved, save] = useState<Snapshot>()
  const [draft, setDraft] = useState<Snapshot>()
  const [conflict, setConflict] = useState<string[]>([])
  const [isSaving, setSaving] = useState(false)
  const form = useForm<SubscriptionFormInput, unknown, SubscriptionFormData>({ resolver: zodResolver(subscriptionSchema), defaultValues: accessFormDefaults })
  const reset = useAccessReset(form, { save, setDraft, setConflict })
  useEffect(() => { if (query.data && !saved) reset(query.data) }, [query.data, saved, reset])
  return { query, catalog, saved, draft, setDraft, isSaving, setSaving, conflict, setConflict, form, reset }
}

type AccessEditorForm = ReturnType<typeof useForm<SubscriptionFormInput, unknown, SubscriptionFormData>>
type SetAccessDocument = {
  save: (snapshot: Snapshot) => void; setDraft: (snapshot: Snapshot) => void; setConflict: (conflicts: string[]) => void
}

function useAccessReset(form: AccessEditorForm, { save, setDraft, setConflict }: SetAccessDocument) {
  return useCallback((value: Snapshot) => {
    const migrated = editorSnapshot(value)
    save(migrated)
    setDraft(migrated)
    form.reset(toAccessFormValues(migrated.config))
    setConflict([])
  }, [form, save, setDraft, setConflict])
}

function useClientRules(form: AccessEditorForm) {
  const fields = useFieldArray({ control: form.control, name: 'rules' })
  const values = form.watch('rules') || []
  return {
    fields: fields.fields, values, overlaps: findOverlappingAccessRules(values),
    onMove: fields.move, onUpdateRule: fields.update, onRemoveRule: fields.remove,
    onResetToDefault: () => fields.replace(defaultSubscriptionRules),
    onAddRule: (rule: SubscriptionRuleFormData) => {
      const index = values.findIndex(value => isCatchAllAccessPattern(value.pattern))
      if (index < 0) fields.append(rule)
      else fields.replace([...values.slice(0, index), rule, ...values.slice(index)])
    },
  }
}

function useApplications(form: AccessEditorForm, t: Text) {
  const fields = useFieldArray({ control: form.control, name: 'applications' })
  return {
    applicationFields: fields.fields, applications: form.watch('applications') || [],
    onMove: fields.move, onAdd: fields.append, onUpdate: fields.update, onRemove: fields.remove,
    onLoadOrReset: () => {
      fields.replace(buildDefaultApplications())
      toast.success(t('settings.subscriptions.applications.loadedDefaults', { defaultValue: 'Default applications loaded' }))
    },
  }
}

function useLeaveAccessGuard(dirty: boolean, t: Text) {
  const leave = t('subscriptionResponsePolicy.ui.leaveTitle')
  useBlocker(({ nextLocation }) => dirty && !/^\/subscriptions\/access(?:\/|$)/.test(nextLocation.pathname) && !window.confirm(leave))
  useBeforeUnload(useCallback(e => {
    if (!dirty) return
    e.preventDefault()
    e.returnValue = ''
  }, [dirty]))
}

function firstFormError(error: unknown): string | undefined {
  if (Array.isArray(error)) {
    for (const item of error) {
      const message = firstFormError(item)
      if (message) return message
    }
    return undefined
  }
  if (!error || typeof error !== 'object') return undefined
  const record = error as Record<string, unknown>
  if (typeof record.message === 'string') return record.message
  for (const item of Object.values(record)) {
    const message = firstFormError(item)
    if (message) return message
  }
  return undefined
}

type DocumentModel = ReturnType<typeof useAccessDocument>
type HwidForm = ReturnType<typeof useDeviceForm>
type AccessCache = ReturnType<typeof useQueryClient>

async function reportSaveError(error: unknown, document: DocumentModel, saved: Snapshot, cache: AccessCache, t: Text) {
  const failure = error as { status?: number; data?: { detail?: string | { msg: string; loc: string[] }[] } }
  if (failure.status === 409) {
    toast.error(t('subscriptionResponsePolicy.ui.errorConflict'))
    const current = await getSubscriptionAccess()
    const next = editorSnapshot(current)
    document.setConflict(changedFields({ ...saved.config, hwid: saved.hwid }, { ...next.config, hwid: next.hwid }))
    cache.setQueryData(accessQueryKey, current)
    return
  }
  const detail = failure.data?.detail
  toast.error(Array.isArray(detail) ? detail.map(x => x.loc.join('.') + ' ' + x.msg).join(', ') : detail || t('settings.subscriptions.saveFailed'))
}

async function commitDocument(ctx: { document: DocumentModel; hwid: HwidForm; deviceValues: HwidSettingsFormInput; deviceDirty: boolean; cache: AccessCache; t: Text },
  saved: Snapshot, draft: Snapshot, data: SubscriptionFormData) {
  const { document, hwid, deviceValues, deviceDirty, cache, t } = ctx
  document.setSaving(true)
  try {
    const result = await saveSubscriptionAccess({
      ...draft, hwid: deviceDirty ? deviceValues : draft.hwid,
      config: { ...draft.config, ...subscriptionAccessPayload(data) },
    })
    document.reset(result)
    hwid.reset(deviceValues)
    cache.setQueryData(accessQueryKey, result)
    toast.success(t('settings.subscriptions.saveSuccess'))
  } catch (error) {
    await reportSaveError(error, document, saved, cache, t)
  } finally { document.setSaving(false) }
}

function useDocumentActions(document: DocumentModel, hwid: HwidForm, deviceDirty: boolean, overlaps: ReturnType<typeof findOverlappingAccessRules>, canEdit: boolean, t: Text) {
  const cache = useQueryClient()
  const navigate = useNavigate()
  const deviceValues = hwid.watch()
  return {
    navigate, deviceValues,
    submit: async (data: SubscriptionFormData) => {
      const { draft, saved, isSaving } = document
      if (!draft || !saved || !canEdit || isSaving) return
      if (overlaps.length && !window.confirm(t('accessEditor.overlap') + ' ' + overlaps.map(o => o.pattern).join(', '))) return
      if (!(await hwid.trigger())) { navigate('/subscriptions/access/hwid'); return }
      return commitDocument({ document, hwid, deviceValues, deviceDirty, cache, t }, saved, draft, data)
    },
    invalid: (errors: FieldErrors<SubscriptionFormInput>) =>
      toast.error(firstFormError(errors) || t('validation.formHasErrors', { defaultValue: 'Please fix the form errors before submitting' })),
  }
}

async function restoreAccessBackup(file: File, document: DocumentModel, hwid: HwidForm, t: Text) {
  try {
    const { input, restored } = await inspectAccessBackup(file, document.saved)
    if (!window.confirm(t('accessEditor.restore'))) return
    document.form.reset(input, { keepDefaultValues: true })
    hwid.reset(accessBackupHwid(restored), { keepDefaultValues: true })
    document.setDraft(restored)
  } catch {
    toast.error(t('validation.formHasErrors'))
  }
}

function useBackupActions(document: DocumentModel, hwid: HwidForm, t: Text) {
  const { saved, query, reset } = document
  return {
    discard: () => {
      if (!saved || !window.confirm(t('subscriptionResponsePolicy.ui.discardTitle'))) return
      reset(query.data ?? saved)
      hwid.reset()
    },
    restore: (file: File) => restoreAccessBackup(file, document, hwid, t),
  }
}

export function useAccessEditor(canEdit: boolean) {
  const { t } = useTranslation()
  const document = useAccessDocument()
  const hwid = useDeviceForm(document.saved)
  const clients = useClientRules(document.form)
  const applications = useApplications(document.form, t)
  const deviceDirty = hwid.formState.isDirty
  const dirty = document.form.formState.isDirty || deviceDirty || JSON.stringify(document.saved) !== JSON.stringify(document.draft)
  useLeaveAccessGuard(dirty, t)
  return {
    ...document, t, hwid, clients, applications, dirty, values: document.form.watch(),
    ...useDocumentActions(document, hwid, deviceDirty, clients.overlaps, canEdit, t), ...useBackupActions(document, hwid, t),
  }
}

export type AccessEditorModel = ReturnType<typeof useAccessEditor>

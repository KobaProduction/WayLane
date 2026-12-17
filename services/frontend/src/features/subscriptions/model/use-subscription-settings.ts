import { DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useState } from 'react'
import { FieldErrors, useFieldArray, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useSettingsContext } from '@/entities/settings'
import { buildDefaultApplications } from './default-applications-catalog'
import {
  defaultSubscriptionRules, subscriptionSchema,
  type SubscriptionSettingsForm, type SubscriptionFormData, type SubscriptionFormInput,
} from './subscription-settings-schema'
import { subscriptionFormValues, subscriptionSettingsPayload } from './subscription-settings-mapper'

type Copy = ReturnType<typeof useTranslation>['t']

function useRules(form: SubscriptionSettingsForm, t: Copy) {
  const {
    fields: ruleFields,
    append: appendRule,
    remove: removeRule,
    move: moveRule,
  } = useFieldArray({
    control: form.control,
    name: 'rules',
  })
  const handleResetToDefault = () => {
    form.setValue('rules', defaultSubscriptionRules)
    toast.success(t('settings.subscriptions.resetToDefaultSuccess', { defaultValue: 'Reset to default settings' }))
  }
  const addRule = () => {
    appendRule({ pattern: '', target: 'links', response_headers: {} })
  }
  return { ruleFields, addRule, removeRule, moveRule, handleResetToDefault }
}

function reportEmptyApplication(t: Copy) {
  toast.error(t('settings.subscriptions.applications.duplicateApplication', {
    defaultValue: 'Please fill in the existing application before adding a new one',
  }))
}

function useApplications(form: SubscriptionSettingsForm, t: Copy) {
  const [isAddAppOpen, setIsAddAppOpen] = useState(false)
  const { fields: applicationFields, append: appendApplication, remove: removeApplication, move: moveApplication } =
    useFieldArray({ control: form.control, name: 'applications' })
  const addApplication = () => {
    if (applicationFields.some(field => !field.name || !field.name.trim())) return reportEmptyApplication(t)
    setIsAddAppOpen(true)
  }
  const handleLoadOrResetApplications = () => {
    form.setValue('applications', buildDefaultApplications())
    toast.success(applicationFields.length === 0
      ? t('settings.subscriptions.applications.loadedDefaults', { defaultValue: 'Defaults loaded' })
      : t('settings.subscriptions.applications.resetToDefaultSuccess', { defaultValue: 'Applications reset to defaults' }))
  }
  return { isAddAppOpen, setIsAddAppOpen, applicationFields, appendApplication, removeApplication, moveApplication, addApplication, handleLoadOrResetApplications }
}

function dragIndexes(fields: { id: string }[], { active, over }: DragEndEvent): [number, number] | null {
  if (!over || active.id === over.id) return null
  const from = fields.findIndex(field => field.id === active.id)
  const to = fields.findIndex(field => field.id === over.id)
  return from === -1 || to === -1 ? null : [from, to]
}

function useCatalogDrag(form: SubscriptionSettingsForm, rules: ReturnType<typeof useRules>, apps: ReturnType<typeof useApplications>) {
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )
  function handleDragEnd(event: DragEndEvent) {
    const ruleMove = dragIndexes(rules.ruleFields, event)
    if (ruleMove) return rules.moveRule(...ruleMove)
    const applicationMove = dragIndexes(apps.applicationFields, event)
    if (!applicationMove) return
    const [from, to] = applicationMove
    const applications = form.getValues('applications')
    const fromPlatform = applications?.[from]?.platform
    if (fromPlatform && fromPlatform === applications?.[to]?.platform) apps.moveApplication(from, to)
  }
  return { sensors, handleDragEnd }
}

function errorFields(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

function linkValidationMessage(link: unknown, t: Copy) {
  const { name, url } = errorFields(link)
  if (name) return t('validation.required', { field: t('settings.subscriptions.applications.downloadLinkName', { defaultValue: 'Download link name' }) })
  if (url) return t('validation.url', { defaultValue: 'Please enter a valid URL' })
}

function applicationValidationMessage(value: unknown, t: Copy) {
  const { name, download_links: links } = errorFields(value)
  if (name) return t('validation.required', { field: t('settings.subscriptions.applications.name') })
  if (errorFields(links).message) {
    return t('settings.subscriptions.applications.downloadLinksRequired', { defaultValue: 'At least one download link is required' })
  }
  return Array.isArray(links) ? links.map(link => linkValidationMessage(link, t)).find(Boolean) : undefined
}

function extractFirstMessage(error: unknown): string | undefined {
  const nested = errorFields(error)
  if (!Array.isArray(error) && typeof nested.message === 'string') return nested.message
  for (const child of Object.values(nested)) {
    const message = extractFirstMessage(child)
    if (message) return message
  }
  return undefined
}

function reportInvalid(errors: FieldErrors<SubscriptionFormInput>, t: Copy) {
  const apps = errors?.applications
  const applicationMessage = Array.isArray(apps) ? apps.map(app => applicationValidationMessage(app, t)).find(Boolean) : undefined
  toast.error(applicationMessage || extractFirstMessage(errors) || t('validation.formHasErrors', { defaultValue: 'Please fix the form errors before submitting' }))
}

function useSubscriptionStorage(form: SubscriptionSettingsForm, t: Copy) {
  const { settings, isLoading, error, updateSettings, isSaving } = useSettingsContext()
  useEffect(() => {
    if (settings?.subscription) form.reset(subscriptionFormValues(settings.subscription))
  }, [settings, form])

  const onSubmit = async (data: SubscriptionFormData) => {
    try {
      await updateSettings(subscriptionSettingsPayload(data))
    } catch {
      // Error handling is done in the parent context
    }
  }
  const handleCancel = () => {
    if (settings?.subscription) {
      form.reset(subscriptionFormValues(settings.subscription))
      toast.success(t('settings.subscriptions.cancelSuccess'))
    }
  }
  return { isLoading, error, isSaving, onSubmit, handleCancel }
}

export function useSubscriptionSettings() {
  const { t } = useTranslation()
  const form = useForm<SubscriptionFormInput, unknown, SubscriptionFormData>({
    resolver: zodResolver(subscriptionSchema),
    defaultValues: subscriptionFormValues(),
  })
  const rules = useRules(form, t)
  const apps = useApplications(form, t)
  const drag = useCatalogDrag(form, rules, apps)
  return {
    form, ...rules, ...apps, ...drag, ...useSubscriptionStorage(form, t),
    onInvalid: (errors: FieldErrors<SubscriptionFormInput>) => reportInvalid(errors, t),
  }
}

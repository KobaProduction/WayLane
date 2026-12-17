import {
  DataLimitResetStrategy,
  getGetGroupsSimpleQueryKey,
  getGetSubscriptionTemplatesQueryKey,
  getGetSubscriptionTemplatesSimpleQueryKey,
  SubscriptionStatusCreate,
  useCreateSubscriptionTemplate,
  useModifySubscriptionTemplate,
} from '@/shared/api/generated'
import { formGigabytesToBytes } from '@/shared/lib/formatByte'
import { queryClient } from '@/shared/lib/query-client'
import useDynamicErrorHandler from '@/shared/lib/use-dynamic-errors'
import type { TimeUnit } from '@/shared/ui/time-unit-select'
import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { subscriptionTemplateFormDefaultValues, type SubscriptionTemplatesFromValueInput } from './subscription-template-form'

export interface SubscriptionTemplateEditorProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean) => void
  form: UseFormReturn<SubscriptionTemplatesFromValueInput>
  editingSubscriptionTemplate: boolean
  editingSubscriptionTemplateId?: number
  editingSubscriptionTemplateDataLimit?: number | null
}

type TemplateForm = UseFormReturn<SubscriptionTemplatesFromValueInput>
type Status = SubscriptionTemplatesFromValueInput['status']

function synchronizeTemplateStatus(form: TemplateForm, status: Status) {
  if (status !== SubscriptionStatusCreate.on_hold) {
    form.setValue('on_hold_timeout', undefined)
  }
  form.clearErrors('on_hold_timeout')
  if (status !== SubscriptionStatusCreate.on_hold) form.clearErrors('expire_duration')
  void form.trigger('expire_duration')
}

function useStatusSynchronization(form: TemplateForm, isDialogOpen: boolean, previous: MutableRefObject<Status>) {
  const status = form.watch('status')
  useEffect(() => {
    if (!isDialogOpen) {
      previous.current = undefined
      return
    }
    const original = previous.current
    previous.current = status
    if (original !== undefined && original !== status) synchronizeTemplateStatus(form, status)
  }, [status, form, isDialogOpen, previous])
  return status
}

function useTemplateGroups(isDialogOpen: boolean) {
  useEffect(() => {
    if (isDialogOpen) void queryClient.invalidateQueries({ queryKey: getGetGroupsSimpleQueryKey({ all: true }) })
  }, [isDialogOpen])
}

function useTemplateReset(props: SubscriptionTemplateEditorProps, canUseResetStrategy: boolean) {
  const { isDialogOpen, editingSubscriptionTemplate, form } = props
  const [timeType, setTimeType] = useState<TimeUnit>('seconds')
  const [expireDurationUnit, setExpireDurationUnit] = useState<TimeUnit>('days')
  const previous = useRef<Status>(undefined)
  useTemplateGroups(isDialogOpen)
  useEffect(() => {
    if (!isDialogOpen || editingSubscriptionTemplate) return
    form.reset(subscriptionTemplateFormDefaultValues)
    setExpireDurationUnit('days')
    setTimeType('seconds')
    previous.current = undefined
  }, [isDialogOpen, editingSubscriptionTemplate, form])
  useTemplateLimits(form, isDialogOpen, canUseResetStrategy, setExpireDurationUnit)
  const status = useStatusSynchronization(form, isDialogOpen, previous)
  return { status, timeType, setTimeType, expireDurationUnit, setExpireDurationUnit }
}

function useTemplateLimits(form: TemplateForm, isDialogOpen: boolean, canUseResetStrategy: boolean, setExpireDurationUnit: (unit: TimeUnit) => void) {
  useEffect(() => {
    if (!isDialogOpen) setExpireDurationUnit('days')
  }, [isDialogOpen, setExpireDurationUnit])
  useEffect(() => {
    if (!canUseResetStrategy) {
      form.setValue('data_limit_reset_strategy', DataLimitResetStrategy.no_reset, { shouldDirty: false, shouldValidate: false })
    }
  }, [canUseResetStrategy, form])
}

export function normalizeTemplateDataLimit(value: number | undefined) {
  const normalized = Number(value ?? 0)
  return Number.isFinite(normalized) && normalized > 0 ? normalized : 0
}

function normalizeTemplateHwidLimit(value: number | null | undefined) {
  if (value == null) return null
  const normalized = Number(value)
  return Number.isFinite(normalized) ? Math.floor(normalized) : null
}

function buildTemplatePayload(values: SubscriptionTemplatesFromValueInput, previousDataLimit: number | null | undefined, canUseResetStrategy: boolean) {
  const status = values.status ?? SubscriptionStatusCreate.active
  const dataLimit = normalizeTemplateDataLimit(values.data_limit)
  return {
    name: values.name,
    data_limit: dataLimit ? formGigabytesToBytes(dataLimit, previousDataLimit) : 0,
    hwid_limit: normalizeTemplateHwidLimit(values.hwid_limit),
    expire_duration: values.expire_duration,
    group_ids: values.groups,
    status,
    on_hold_timeout: status === SubscriptionStatusCreate.on_hold ? values.on_hold_timeout : undefined,
    data_limit_reset_strategy: canUseResetStrategy && dataLimit ? values.data_limit_reset_strategy : DataLimitResetStrategy.no_reset,
    reset_usages: values.reset_usages,
    extra_settings: values.method ? { method: values.method } : undefined,
  }
}

const templateFields = [
  'name', 'data_limit', 'hwid_limit', 'expire_duration', 'groups', 'status',
  'on_hold_timeout', 'data_limit_reset_strategy', 'method', 'reset_usages',
]

type Translate = ReturnType<typeof useTranslation>['t']
type TemplatePayload = ReturnType<typeof buildTemplatePayload>
type TemplateMutations = {
  add: ReturnType<typeof useCreateSubscriptionTemplate>
  modify: ReturnType<typeof useModifySubscriptionTemplate>
}

async function commitTemplate(mutations: TemplateMutations, templateId: number | undefined, data: TemplatePayload, t: Translate) {
  if (templateId) {
    await mutations.modify.mutateAsync({ templateId, data })
    toast.success(t('templates.editSuccess', {
      name: data.name,
      defaultValue: 'User Templates «{name}» has been updated successfully',
    }))
  } else {
    await mutations.add.mutateAsync({ data })
    toast.success(t('templates.createSuccess', {
      name: data.name,
      defaultValue: 'Subscription template «{name}» has been created successfully',
    }))
  }
}

function completeTemplateSave({ onOpenChange, form }: SubscriptionTemplateEditorProps) {
  void queryClient.invalidateQueries({ queryKey: getGetSubscriptionTemplatesQueryKey() })
  void queryClient.invalidateQueries({ queryKey: getGetSubscriptionTemplatesSimpleQueryKey() })
  onOpenChange(false)
  form.reset()
}

function templateSubmission(props: SubscriptionTemplateEditorProps, values: SubscriptionTemplatesFromValueInput, canUseResetStrategy: boolean) {
  const prior = props.editingSubscriptionTemplate ? props.editingSubscriptionTemplateDataLimit : undefined
  return {
    data: buildTemplatePayload(values, prior, canUseResetStrategy),
    templateId: props.editingSubscriptionTemplate ? props.editingSubscriptionTemplateId : undefined,
  }
}

function useTemplateSubmit(props: SubscriptionTemplateEditorProps, canUseResetStrategy: boolean) {
  const { t } = useTranslation()
  const add = useCreateSubscriptionTemplate()
  const modify = useModifySubscriptionTemplate()
  const handleError = useDynamicErrorHandler()
  const [loading, setLoading] = useState(false)
  const onSubmit = async (values: SubscriptionTemplatesFromValueInput) => {
    setLoading(true)
    try {
      const { data, templateId } = templateSubmission(props, values, canUseResetStrategy)
      await commitTemplate({ add, modify }, templateId, data, t)
      completeTemplateSave(props)
    } catch (error) {
      handleError({ error, fields: templateFields, form: props.form, contextKey: 'groups' })
    } finally {
      setLoading(false)
    }
  }
  return { onSubmit, loading }
}

export function useSubscriptionTemplateEditor(props: SubscriptionTemplateEditorProps, canUseResetStrategy: boolean) {
  const control = useTemplateReset(props, canUseResetStrategy)
  const submission = useTemplateSubmit(props, canUseResetStrategy)
  return { ...control, ...submission }
}

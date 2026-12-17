import type { HostFormValues } from '@/entities/host'
import { CustomVariablesPopover, VariablesList, VariablesPopover } from '@/entities/subscription'
import { SubscriptionStatus } from '@/shared/api/generated'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Loader2 } from 'lucide-react'
import type { ControllerRenderProps } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { HostEditorForm } from '../model/host-modal-model'
import type { XrayHostTemplates } from '../model/use-host-modal-data'
import { ArrayInput } from './array-input'
import { HostFieldHelp } from './host-field-help'

const statusOptions = [
  { value: SubscriptionStatus.active, label: 'hostsDialog.status.active' },
  { value: SubscriptionStatus.disabled, label: 'hostsDialog.status.disabled' },
  { value: SubscriptionStatus.limited, label: 'hostsDialog.status.limited' },
  { value: SubscriptionStatus.expired, label: 'hostsDialog.status.expired' },
  { value: SubscriptionStatus.on_hold, label: 'hostsDialog.status.onHold' },
] as const

const XRAY_TEMPLATE_INBOUND_DEFAULT_VALUE = '__xray_template_inbound_default__'

function useHostFieldLayout() {
  const { t } = useTranslation()
  const dir = useDirDetection()
  return { t, dir }
}

function InboundSelector({ form, field, inbounds, isLoadingInbounds }: { form: HostEditorForm; field: ControllerRenderProps<HostFormValues, 'inbound_tag'>; inbounds: string[]; isLoadingInbounds: boolean }) {
  const { t, dir } = useHostFieldLayout()
  return (
    <FormItem>
      <FormLabel>{t('inbound')}</FormLabel>
      <Select dir={dir} onValueChange={field.onChange} value={field.value} disabled={isLoadingInbounds}>
        <FormControl className={cn(!!form.formState.errors.inbound_tag && 'border-destructive')}>
          <SelectTrigger className="py-5">
            <SelectValue placeholder={isLoadingInbounds ? t('loading', { defaultValue: 'Loading...' }) : t('hostsDialog.selectInbound')} />
          </SelectTrigger>
        </FormControl>
        <SelectContent dir="ltr">
          {isLoadingInbounds ? (
            <SelectItem className="px-4" value="__loading_inbounds__" disabled>
              <span className="flex items-center gap-2">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t('loading', { defaultValue: 'Loading...' })}
              </span>
            </SelectItem>
          ) : (
            inbounds.map(tag => (
              <SelectItem className="cursor-pointer px-4" value={tag} key={tag}>
                {tag}
              </SelectItem>
            ))
          )}
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

export function HostInboundField({ form, inbounds, isLoadingInbounds }: { form: HostEditorForm; inbounds: string[]; isLoadingInbounds: boolean }) {
  return (
   <FormField
     control={form.control}
     name="inbound_tag"
      render={({ field }) => <InboundSelector form={form} field={field} inbounds={inbounds} isLoadingInbounds={isLoadingInbounds} />}
   />
  )
}

function selectedTemplateId(raw: number | string | null | undefined) {
  if (raw == null) return null
  const valid = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(valid) && valid > 0 ? valid : null
}

function updateHostTemplate(form: HostEditorForm, value: string) {
  const options = { shouldDirty: true, shouldTouch: true, shouldValidate: true }
  if (value === XRAY_TEMPLATE_INBOUND_DEFAULT_VALUE) {
    form.setValue('subscription_templates.xray', null, options)
    return
  }
  const id = Number.parseInt(value, 10)
  if (Number.isFinite(id)) form.setValue('subscription_templates', { xray: id }, options)
}

function TemplateSelector({ form, field, templates }: { form: HostEditorForm; field: ControllerRenderProps<HostFormValues, 'subscription_templates.xray'>; templates: XrayHostTemplates }) {
  const { t, dir } = useHostFieldLayout()
  const { xrayTemplates, isLoadingXrayTemplates, isXrayTemplateSelectDisabled, xrayTemplatePlaceholder } = templates
  const parsedXrayTemplateId = selectedTemplateId(field.value)
  const hasSelectedTemplate = parsedXrayTemplateId != null && xrayTemplates.some(template => Number(template.id) === parsedXrayTemplateId)
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.xrayTemplate')} info={t('hostsDialog.xrayTemplateInfo')} />
      <Select
        dir={dir}
        value={parsedXrayTemplateId != null ? String(parsedXrayTemplateId) : XRAY_TEMPLATE_INBOUND_DEFAULT_VALUE}
         onValueChange={value => updateHostTemplate(form, value)}
        disabled={isXrayTemplateSelectDisabled}
      >
        <FormControl>
          <SelectTrigger className="py-5" disabled={isXrayTemplateSelectDisabled}>
            <SelectValue placeholder={xrayTemplatePlaceholder} />
          </SelectTrigger>
        </FormControl>
        <SelectContent dir={dir}>
          <SelectItem className="cursor-pointer px-4" value={XRAY_TEMPLATE_INBOUND_DEFAULT_VALUE}>
            {t('hostsDialog.inboundDefault')}
          </SelectItem>
          {!hasSelectedTemplate && parsedXrayTemplateId != null ? (
            <SelectItem className="px-4" value={String(parsedXrayTemplateId)}>
              {t('hostsDialog.unknownXrayTemplate', { id: parsedXrayTemplateId })}
            </SelectItem>
          ) : null}
          {isLoadingXrayTemplates ? (
            <SelectItem className="px-4" value="__loading_xray_templates__" disabled>
              <span className="flex items-center gap-2">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t('loading', { defaultValue: 'Loading...' })}
              </span>
            </SelectItem>
          ) : (
            xrayTemplates.map(template => (
              <SelectItem className="cursor-pointer px-4" key={template.id} value={String(template.id)}>
                {template.name}
              </SelectItem>
            ))
          )}
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

export function HostTemplateField({ form, templates }: { form: HostEditorForm; templates: XrayHostTemplates }) {
  return (
   <FormField
     control={form.control}
     name="subscription_templates.xray"
      render={({ field }) => <TemplateSelector form={form} field={field} templates={templates} />}
   />
  )
}

function StatusSelector({ field }: { field: ControllerRenderProps<HostFormValues, 'status'> }) {
  const { t, dir } = useHostFieldLayout()
  return (
    <FormItem>
      <FormLabel>{t('hostsDialog.status.label')}</FormLabel>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1">
          {field.value && field.value.length > 0 ? (
            field.value.map(status => {
              const option = statusOptions.find(opt => opt.value === status)
              if (!option) return null
              return (
                <span key={status} className="bg-muted/80 flex items-center gap-2 rounded-md px-2 py-1 text-sm">
                  {t(option.label)}
                  <button
                    type="button"
                    className="hover:text-destructive"
                    onClick={() => {
                      field.onChange(field.value.filter(s => s !== status))
                    }}
                  >
                    ×
                  </button>
                </span>
              )
            })
          ) : (
            <span className="text-muted-foreground text-sm">{t('hostsDialog.noStatus')}</span>
          )}
        </div>
        <Select
          value=""
          onValueChange={(value: SubscriptionStatus) => {
            if (!value) return
            const currentValue = field.value || []
            if (!currentValue.includes(value)) {
              field.onChange([...currentValue, value])
            }
          }}
        >
          <FormControl>
            <SelectTrigger dir={dir} className="w-full py-5">
              <SelectValue placeholder={t('hostsDialog.selectStatus')} />
            </SelectTrigger>
          </FormControl>
          <SelectContent dir={dir} className="bg-background">
            {statusOptions.map(option => (
              <SelectItem
                key={option.value}
                value={option.value}
                className="focus:bg-accent flex cursor-pointer items-center gap-2 px-4 py-2"
                disabled={field.value?.includes(option.value)}
              >
                <div className="flex w-full items-center gap-3">
                  <Checkbox checked={field.value?.includes(option.value)} className="h-4 w-4" />
                  <span className="text-sm font-normal">{t(option.label)}</span>
                </div>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {field.value && field.value.length > 0 && (
          <Button type="button" variant="outline" size="sm" onClick={() => field.onChange([])} className="w-full">
            {t('hostsDialog.clearAllStatuses')}
          </Button>
        )}
      </div>
      <FormMessage />
    </FormItem>
  )
}

export function HostStatusField({ form }: { form: HostEditorForm }) {
  return (
   <FormField
     control={form.control}
     name="status"
      render={({ field }) => <StatusSelector field={field} />}
   />
  )
}

function HostPortValue({ form, field }: { form: HostEditorForm; field: ControllerRenderProps<HostFormValues, 'port'> }) {
  const { t } = useHostFieldLayout()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.port')} info={t('hostsDialog.port.info')} />
      <FormControl>
        <Input
          placeholder="443"
          isError={!!form.formState.errors.port}
          type="number"
          autoComplete="off"
          {...field}
          onChange={e => {
            const val = e.target.value
            field.onChange(val === '' ? '' : Number.parseInt(val, 10))
          }}
          value={field.value === null || field.value === undefined ? '' : field.value}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

export function HostAddressFields({ form }: { form: HostEditorForm }) {
  const { t } = useTranslation()
  return (
    <>
      <FormField
        control={form.control}
        name="remark"
        render={({ field }) => (
          <FormItem>
            <div className="flex items-center gap-2">
              <FormLabel>{t('remark')}</FormLabel>
              <VariablesPopover includeProtocolTransport />
              <CustomVariablesPopover />
            </div>
            <FormControl>
              <Input placeholder="Remark (e.g. WayLane-Host)" isError={!!form.formState.errors.remark} {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <div className="!mb-4 grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(7rem,1fr)]">
        <div className="min-w-0">
          <FormField
            control={form.control}
            name="address"
            render={({ field }) => {
              const infoContent = <VariablesList includeProtocolTransport />

              return <ArrayInput field={field} placeholder="example.com" label={t('hostsDialog.address')} infoContent={infoContent} customVariablesTrigger={<CustomVariablesPopover />} />
            }}
          />
        </div>
        <div className="min-w-0">
          <FormField
            control={form.control}
            name="port"
             render={({ field }) => <HostPortValue form={form} field={field} />}
          />
        </div>
      </div>
    </>
  )
}

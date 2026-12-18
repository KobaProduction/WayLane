import { GroupsSelector } from '@/entities/group'
import { DecimalInput } from '@/shared/ui/decimal-input'
import { TimeUnitSelect, TIME_UNIT_SECONDS, type TimeUnit } from '@/shared/ui/time-unit-select'
import { useDraftExit } from '@/shared/lib/use-draft-exit'
import { useGuardedFormSubmit } from '@/shared/lib/use-guarded-form-submit'
import { DraftExitConfirmation } from '@/shared/ui/draft-exit-confirmation'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { hasPermission, useAdmin } from '@/entities/administrator'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { DataLimitResetStrategy, ShadowsocksMethods, SubscriptionStatusCreate } from '@/shared/api/generated'
import { formatBytes } from '@/shared/lib/formatByte'
import { toWholeSeconds } from '@/shared/lib/timeUnitSeconds'
import React, { useState } from 'react'
import type { ControllerRenderProps } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { ChevronDown, FileUser, Pencil } from 'lucide-react'
import type { SubscriptionTemplatesFromValueInput } from '../model/subscription-template-form'
import { normalizeTemplateDataLimit, useSubscriptionTemplateEditor, type SubscriptionTemplateEditorProps } from '../model/use-subscription-template-editor'

type TemplateForm = SubscriptionTemplateEditorProps['form']
type TemplateEditor = ReturnType<typeof useSubscriptionTemplateEditor>
type TemplateField<Name extends keyof SubscriptionTemplatesFromValueInput> = ControllerRenderProps<SubscriptionTemplatesFromValueInput, Name>

type StatusSelectItemProps = {
  value: string
  children: React.ReactNode
  onSelect?: (value: string) => void
}

const StatusSelect = ({ value, onValueChange, placeholder, children }: { value?: string; onValueChange?: (value: string) => void; placeholder?: string; children: React.ReactNode }) => {
  const [open, setOpen] = useState(false)
  const { t } = useTranslation()

  const handleSelect = (selectedValue: string) => {
    onValueChange?.(selectedValue)
    setOpen(false)
  }

  const getStatusText = (statusValue?: string) => {
    if (!statusValue) return placeholder || t('status.active', { defaultValue: 'Active' })

    switch (statusValue) {
      case SubscriptionStatusCreate.active:
        return t('status.active', { defaultValue: 'Active' })
      case SubscriptionStatusCreate.on_hold:
        return t('status.on_hold', { defaultValue: 'On Hold' })
      default:
        return placeholder || t('status.active', { defaultValue: 'Active' })
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" role="combobox" aria-expanded={open} className="h-9 w-full justify-between px-3 py-2 text-sm">
          <span className="truncate">{getStatusText(value)}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-1" align="start">
        {React.Children.map(children, child => {
          if (React.isValidElement<StatusSelectItemProps>(child) && typeof child.props.value === 'string') {
            return React.cloneElement(child, {
              onSelect: handleSelect,
            })
          }
          return child
        })}
      </PopoverContent>
    </Popover>
  )
}

const StatusSelectItem = ({ value, children, onSelect }: StatusSelectItemProps) => {
  const getDotColor = () => {
    switch (value) {
      case SubscriptionStatusCreate.active:
        return 'bg-green-500'
      case SubscriptionStatusCreate.on_hold:
        return 'bg-violet-500'
      default:
        return 'bg-gray-500'
    }
  }

  return (
    <div
      className="hover:bg-accent hover:text-accent-foreground relative flex w-full min-w-0 cursor-pointer items-center rounded-sm px-2 py-2 text-sm transition-colors outline-none select-none"
      onClick={() => onSelect?.(value)}
    >
      <span className="min-w-0 flex-1 truncate pr-2">{children}</span>
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        <div className={`h-2 w-2 rounded-full ${getDotColor()}`} />
      </span>
    </div>
  )
}

function TemplateIdentityFields({ form }: { form: TemplateForm }) {
  const { t } = useTranslation()
  return (
    <div className="flex w-full flex-row gap-2">
      <FormField
        control={form.control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('templates.name')}</FormLabel>
            <FormControl>
              <Input placeholder={t('templates.name')} isError={!!form.formState.errors.name} {...field} className="min-w-40 sm:w-72" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="status"
        render={({ field }) => (
          <FormItem className="w-full">
            <FormLabel>{t('templates.status')}</FormLabel>
            <FormControl>
              <StatusSelect value={field.value} onValueChange={field.onChange} placeholder={t('status.active', { defaultValue: 'Active' })}>
                <StatusSelectItem value={SubscriptionStatusCreate.active}>{t('status.active', { defaultValue: 'Active' })}</StatusSelectItem>
                <StatusSelectItem value={SubscriptionStatusCreate.on_hold}>{t('status.on_hold', { defaultValue: 'On Hold' })}</StatusSelectItem>
              </StatusSelect>
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  )
}

function TemplateDataLimitField({ form }: { form: TemplateForm }) {
  const { t } = useTranslation()
  return (
    <FormField
      control={form.control}
      name="data_limit"
      render={({ field }) => (
        <FormItem className="relative flex-1">
          <FormLabel>{t('templates.dataLimit')}</FormLabel>
          <FormControl>
            <div className="relative">
              <DecimalInput placeholder={t('templates.dataLimit')} value={field.value} emptyValue={0} zeroValue={0} onValueChange={value => field.onChange(value ?? 0)} className="pr-10" />
              <span className="text-muted-foreground pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm font-medium">{t('subscriptionDialog.gb', { defaultValue: 'GB' })}</span>
            </div>
          </FormControl>
          {field.value !== null && field.value !== undefined && field.value > 0 && field.value < 1 && (
            <p dir="ltr" className="text-muted-foreground mt-2 w-full text-end text-xs">
              {formatBytes(Math.round(field.value * 1024 * 1024 * 1024))}
            </p>
          )}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

function TemplateResetStrategyField({ form, canUseResetStrategy }: { form: TemplateForm; canUseResetStrategy: boolean }) {
  const hasDataLimit = normalizeTemplateDataLimit(form.watch('data_limit')) > 0
  return (
    <FormField
      control={form.control}
      name="data_limit_reset_strategy"
      render={({ field }) => canUseResetStrategy && hasDataLimit ? <ResetStrategySelect field={field} /> : <></>}
    />
  )
}

function ResetStrategySelect({ field }: { field: TemplateField<'data_limit_reset_strategy'> }) {
  const { t } = useTranslation()
  return (
    <FormItem className="flex-1">
      <FormLabel>{t('templates.userDataLimitStrategy')}</FormLabel>
      <Select onValueChange={field.onChange} value={field.value}>
        <FormControl>
          <SelectTrigger>
            <SelectValue placeholder={t('subscriptionDialog.resetStrategyNo', { defaultValue: 'No' })} />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value={DataLimitResetStrategy['no_reset']}>{t('subscriptionDialog.resetStrategyNo')}</SelectItem>
          <SelectItem value={DataLimitResetStrategy['day']}>{t('subscriptionDialog.resetStrategyDaily')}</SelectItem>
          <SelectItem value={DataLimitResetStrategy['week']}>{t('subscriptionDialog.resetStrategyWeekly')}</SelectItem>
          <SelectItem value={DataLimitResetStrategy['month']}>{t('subscriptionDialog.resetStrategyMonthly')}</SelectItem>
          <SelectItem value={DataLimitResetStrategy['year']}>{t('subscriptionDialog.resetStrategyAnnually')}</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

type ExpiryUnits = Pick<TemplateEditor, 'expireDurationUnit' | 'setExpireDurationUnit'>

function TemplateExpiryField({ form, units }: { form: TemplateForm; units: ExpiryUnits }) {
  return (
    <FormField
      control={form.control}
      name="expire_duration"
      render={({ field }) => <ExpiryInput field={field} units={units} form={form} />}
    />
  )
}

function ExpiryInput({ field, units, form }: { field: TemplateField<'expire_duration'>; units: ExpiryUnits; form: TemplateForm }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const { expireDurationUnit, setExpireDurationUnit } = units
  const unitSeconds = TIME_UNIT_SECONDS[expireDurationUnit]
  return (
    <FormItem className="flex-1">
      <FormLabel className="text-left">{t('templates.expire')}</FormLabel>
      <FormControl>
        <div className="relative" dir="ltr">
          <DecimalInput
            placeholder={t('templates.expire')}
            value={field.value}
            emptyValue={0}
            zeroValue={0}
            toDisplayValue={value => value / unitSeconds}
            toValue={displayValue => toWholeSeconds(displayValue, unitSeconds)}
            onValueChange={value => {
              field.onChange(value ?? 0)
              void form.trigger('expire_duration')
            }}
            className={dir === 'rtl' ? 'pl-20' : 'pr-20'}
          />
          <TimeUnitSelect
            value={expireDurationUnit}
            onValueChange={setExpireDurationUnit}
            triggerClassName={`absolute top-0 h-full w-20 rounded-none border-y-0 focus:ring-0 focus:ring-offset-0 ${dir === 'rtl' ? 'left-0 border-l-0' : 'right-0 border-r-0'}`}
          />
        </div>
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function TemplateUsageFields({ form }: { form: TemplateForm }) {
  const { t } = useTranslation()
  return (
    <>
      <FormField
        control={form.control}
        name="reset_usages"
        render={({ field }) => (
          <FormItem className="flex flex-row items-center justify-between space-y-0 rounded-lg border p-4">
            <div className="space-y-0.5">
              <FormLabel className="text-base">
                {t('templates.resetUsages', {
                  defaultValue: 'Reset Usages',
                })}
              </FormLabel>
            </div>
            <FormControl>
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            </FormControl>
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="hwid_limit"
        render={({ field }) => (
          <FormItem className="relative flex-1">
            <FormLabel>{t('templates.hwidLimit', { defaultValue: 'HWID Limit' })}</FormLabel>
            <FormControl>
              <DecimalInput
                placeholder={t('templates.hwidLimitPlaceholder', { defaultValue: 'Empty = default, 0 = unlimited' })}
                value={field.value}
                emptyValue={undefined}
                zeroValue={0}
                keepZeroOnBlur
                normalizeDisplayValueOnBlur={Math.floor}
                onValueChange={value => field.onChange(value ?? null)}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  )
}

type TimeoutUnits = Pick<TemplateEditor, 'timeType' | 'setTimeType'>
type Status = TemplateEditor['status']

function TemplateTimeoutField({ form, status, units }: { form: TemplateForm; status: Status; units: TimeoutUnits }) {
  return (
    <FormField
      control={form.control}
      name="on_hold_timeout"
      render={({ field }) => status === SubscriptionStatusCreate.on_hold ? <TimeoutInput field={field} units={units} /> : <></>}
    />
  )
}

function displayTimeout(value: number | undefined, unit: TimeUnit) {
  return value == null || value === 0 ? '' : value / TIME_UNIT_SECONDS[unit]
}

function parseTimeout(value: string, unit: TimeUnit) {
  const numeric = parseFloat(value)
  if (isNaN(numeric) || numeric < 0) return undefined
  return toWholeSeconds(numeric, TIME_UNIT_SECONDS[unit])
}

function TimeoutInput({ field, units }: { field: TemplateField<'on_hold_timeout'>; units: TimeoutUnits }) {
  const { t } = useTranslation()
  const { timeType, setTimeType } = units
  return (
    <FormItem className="flex-1">
      <FormLabel>{t('templates.onHoldTimeout')}</FormLabel>
      <FormControl>
        <div className="border-border flex flex-row overflow-hidden rounded-md border">
          <div className="flex-[3]">
            <Input
              type="number"
              step="any"
              min="0"
              placeholder={t('templates.onHoldTimeout')}
              value={displayTimeout(field.value, timeType)}
              onChange={e => {
                const secondsValue = parseTimeout(e.target.value, timeType)
                field.onChange(secondsValue)
              }}
              className="flex-[3] rounded-none border-0 focus-visible:ring-0 focus-visible:ring-offset-0"
            />
          </div>
          <div className="w-20 shrink-0">
            <TimeUnitSelect value={timeType} onValueChange={setTimeType} triggerClassName="w-full rounded-none border-0 px-2 focus:ring-0 focus:ring-offset-0" />
          </div>
        </div>
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function TemplateGroupFields({ form, canManageGroups }: { form: TemplateForm; canManageGroups: boolean }) {
  const { t } = useTranslation()
  return (
    <div className="w-full flex-1 space-y-4">
      <FormField
        control={form.control}
        name="method"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('templates.method')}</FormLabel>
            <Select onValueChange={field.onChange} value={field.value}>
              <FormControl>
                <SelectTrigger>
                  <SelectValue placeholder={t('subscriptionDialog.proxySettings.method', { defaultValue: 'Select Method' })} />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                <SelectItem value={ShadowsocksMethods['aes-128-gcm']}>aes-128-gcm</SelectItem>
                <SelectItem value={ShadowsocksMethods['aes-256-gcm']}>aes-256-gcm</SelectItem>
                <SelectItem value={ShadowsocksMethods['chacha20-ietf-poly1305']}>chacha20-ietf-poly1305</SelectItem>
                <SelectItem value={ShadowsocksMethods['xchacha20-poly1305']}>xchacha20-poly1305</SelectItem>
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField control={form.control} name="groups" render={({ field }) => <GroupsSelector canManageGroups={canManageGroups} control={form.control} name="groups" onGroupsChange={field.onChange} />} />
    </div>
  )
}

export default function SubscriptionTemplateModal(props: SubscriptionTemplateEditorProps) {
  const { isDialogOpen, onSaved, form, editingSubscriptionTemplate } = props
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const canUseResetStrategy = admin?.role?.features?.can_use_reset_strategy !== false
  const editor = useSubscriptionTemplateEditor(props, canUseResetStrategy)
  const { onSubmit: save, status } = editor
  const { isPending: loading, onSubmit, isSaving } = useGuardedFormSubmit(form, save)
  const exit = useDraftExit({ open: isDialogOpen, dirty: form.formState.isDirty, busy: loading, isSaving, finishClose: onSaved })
  return <>
    <Dialog open={isDialogOpen} onOpenChange={open => { if (!open) exit.requestClose() }}>
      <DialogContent className="h-auto max-w-[1000px]" showCloseButton={!loading}
        onOpenAutoFocus={event => { event.preventDefault(); form.setFocus('name') }}
        onCloseAutoFocus={event => { event.preventDefault(); props.restoreFocus() }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {editingSubscriptionTemplate ? <Pencil className="h-5 w-5" /> : <FileUser className="h-5 w-5" />}
            <span>{editingSubscriptionTemplate ? t('editSubscriptionTemplateModal.title') : t('subscriptionTemplateModal.title')}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">{t('subscriptionTemplateModal.description', { defaultValue: 'Configure user template settings.' })}</DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={onSubmit} className="flex flex-col">
            <fieldset disabled={loading} className="-mr-4 flex min-w-0 max-h-[80dvh] flex-col items-start gap-4 overflow-y-auto px-2 pr-4 pb-6 sm:max-h-[75dvh] sm:flex-row">
              <div className="w-full flex-1 space-y-4">
                <TemplateIdentityFields form={form} />
                <TemplateDataLimitField form={form} />
                <TemplateResetStrategyField form={form} canUseResetStrategy={canUseResetStrategy} />
                <TemplateExpiryField form={form} units={editor} />
                <TemplateUsageFields form={form} />
                <TemplateTimeoutField form={form} status={status} units={editor} />
              </div>
              <TemplateGroupFields form={form} canManageGroups={hasPermission(admin, 'groups', 'create')} />
            </fieldset>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={exit.requestClose} disabled={loading}>
                {t('cancel')}
              </Button>
              <LoaderButton type="submit" isLoading={loading} loadingText={editingSubscriptionTemplate ? t('modifying', { defaultValue: 'Modifying...' }) : t('creating')}>
                {editingSubscriptionTemplate ? t('modify', { defaultValue: 'Modify' }) : t('create')}
              </LoaderButton>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
    <DraftExitConfirmation exit={exit} />
  </>
}

import { Bell } from 'lucide-react'
import { type UseFormReturn, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Checkbox } from '@/shared/ui/checkbox'
import { FormControl, FormField, FormItem, FormLabel } from '@/shared/ui/form'
import { Switch } from '@/shared/ui/switch'
import { adminNotifications, type AdminFormValuesInput } from '../model/admin-form'

const NOTIFICATIONS = [
  ['create', 'create'],
  ['modify', 'modify'],
  ['delete', 'delete'],
  ['status_change', 'statusChange'],
  ['reset_data_usage', 'resetDataUsage'],
  ['data_reset_by_next', 'dataResetByNext'],
  ['subscription_revoked', 'subscriptionRevoked'],
] as const satisfies readonly (readonly [keyof NonNullable<AdminFormValuesInput['notification_enable']>, string])[]

export function AdminNotificationsSection({ form }: { form: UseFormReturn<AdminFormValuesInput> }) {
  const { t } = useTranslation()
  const settings = useWatch({ control: form.control, name: 'notification_enable' })
  const enabled = NOTIFICATIONS.filter(([key]) => settings?.[key]).length

  return (
    <AccordionItem className="rounded-md border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="notifications">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Bell className="h-4 w-4" />
          <span>{t('settings.notifications.filterTitle')}</span>
          <span className="text-muted-foreground text-xs">{enabled}/{NOTIFICATIONS.length}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-1 pt-1">
        <div className="bg-muted/30 flex items-center justify-between gap-3 rounded-md px-3 py-2">
          <span className="text-muted-foreground text-xs">{t('settings.notifications.toggleAll', { defaultValue: 'Toggle all notifications' })}</span>
          <Switch
            checked={enabled === NOTIFICATIONS.length}
            onCheckedChange={checked => form.setValue('notification_enable', adminNotifications(checked), { shouldDirty: true })}
            className="shrink-0"
          />
        </div>
        <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {NOTIFICATIONS.map(([key, label]) => (
            <FormField
              key={key}
              control={form.control}
              name={`notification_enable.${key}`}
              render={({ field }) => (
                <FormItem className="hover:bg-muted/40 flex items-center space-y-0 gap-x-2 rounded-sm px-2 py-1.5 transition-colors">
                  <FormControl>
                    <Checkbox checked={field.value || false} onCheckedChange={field.onChange} className="h-4 w-4" />
                  </FormControl>
                  <FormLabel className="cursor-pointer text-xs leading-none font-normal">{t(`settings.notifications.subPermissions.${label}`)}</FormLabel>
                </FormItem>
              )}
            />
          ))}
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}

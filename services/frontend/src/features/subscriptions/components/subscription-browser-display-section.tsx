import { FormControl, FormField, FormItem, FormLabel } from '@/components/ui/form'
import { Switch } from '@/components/ui/switch'
import { useTranslation } from 'react-i18next'
import { browserDisplayDefaults, type SubscriptionSettingsForm } from './subscription-settings-schema'

type BrowserDisplayKey = keyof typeof browserDisplayDefaults

const displayOptions: BrowserDisplayKey[] = [
  'profile_title',
  'subscription_id',
  'status',
  'traffic_limit',
  'traffic_used',
  'expiry',
  'announcement',
  'announcement_link',
  'support_link',
  'applications',
  'config_links',
]

export function SubscriptionBrowserDisplaySection({ form }: { form: SubscriptionSettingsForm }) {
  const { t } = useTranslation()
  const key = 'subscriptionBrowserDisplay'

  return (
    <section className="space-y-4">
      <div className="space-y-2">
        <h3 className="text-base font-semibold sm:text-lg">{t(`${key}.title`)}</h3>
        <p className="text-muted-foreground text-xs sm:text-sm">{t(`${key}.description`)}</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {displayOptions.map(option => (
          <FormField
            key={option}
            control={form.control}
            name={`browser_display.${option}`}
            render={({ field }) => (
              <FormItem className="flex min-w-0 items-center justify-between gap-4 rounded-lg border p-3">
                <FormLabel className="min-w-0 flex-1 text-sm font-medium">{t(`${key}.${option}`)}</FormLabel>
                <FormControl>
                  <Switch
                    checked={field.value ?? browserDisplayDefaults[option]}
                    onCheckedChange={field.onChange}
                    aria-label={t(`${key}.${option}`)}
                  />
                </FormControl>
              </FormItem>
            )}
          />
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{t(`${key}.safetyHint`)}</p>
    </section>
  )
}

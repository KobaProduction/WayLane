import { SubscriptionInfoHint } from './subscription-info-hint'
import { browserDisplayDefaults, type SubscriptionSettingsForm } from './subscription-settings-schema'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useTranslation } from 'react-i18next'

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
  const display = form.watch('browser_display') || browserDisplayDefaults

  return (
    <section className="space-y-4" data-testid="subscription-browser-display">
      <div className="flex items-center gap-2">
        <h3 className="text-base font-semibold">{t(`${key}.title`)}</h3>
        <SubscriptionInfoHint content={<>{t(`${key}.description`)}<span className="mt-2 block">{t(`${key}.safetyHint`)}</span></>} />
      </div>
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('settings.subscriptions.browserDisplay.option', { defaultValue: 'Page element' })}</TableHead>
              <TableHead className="w-[120px] text-right">{t('enabled', { defaultValue: 'Enabled' })}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {displayOptions.map(option => {
              const label = t(`${key}.${option}`)
              const enabled = display[option] ?? browserDisplayDefaults[option]
              return (
                <TableRow key={option}>
                  <TableCell className="font-medium">{label}</TableCell>
                  <TableCell className="text-right">
                    <Switch
                      checked={enabled}
                      onCheckedChange={checked => form.setValue(`browser_display.${option}`, checked, { shouldDirty: true, shouldValidate: true })}
                      aria-label={label}
                    />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

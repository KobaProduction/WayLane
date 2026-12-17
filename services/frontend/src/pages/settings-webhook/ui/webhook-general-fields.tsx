import { useTranslation } from 'react-i18next'
import { Webhook } from 'lucide-react'
import { SubscriptionInfoHint } from '@/features/subscriptions'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import { TabsContent } from '@/shared/ui/tabs'
import type { WebhookForm } from '../model/use-webhook-settings'

export function WebhookGeneralFields({ form }: { form: WebhookForm }) {
  const { t } = useTranslation()
  return (
    <TabsContent value="general" className="space-y-4 pt-4">
      <FormField
        control={form.control}
        name="enable"
        render={({ field }) => (
          <FormItem className="flex items-center justify-between gap-3 rounded-md border px-3 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Webhook className="size-4 shrink-0 text-muted-foreground" />
              <FormLabel className="mb-0">{t('settings.webhook.general.enable')}</FormLabel>
              <SubscriptionInfoHint content={t('settings.webhook.general.enableDescription')} />
            </div>
            <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl>
          </FormItem>
        )}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          control={form.control}
          name="timeout"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center gap-2">
                <FormLabel>{t('settings.webhook.general.timeout')}</FormLabel>
                <SubscriptionInfoHint content={t('settings.webhook.general.timeoutDescription')} />
              </div>
              <FormControl>
                <Input type="number" min={1} max={300} step={1} value={String(field.value ?? 30)} onChange={event => field.onChange(Number(event.target.value) || 30)} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="recurrent"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center gap-2">
                <FormLabel>{t('settings.webhook.general.recurrent')}</FormLabel>
                <SubscriptionInfoHint content={t('settings.webhook.general.recurrentDescription')} />
              </div>
              <FormControl>
                <Input type="number" min={1} max={24} step={1} value={String(field.value ?? 3)} onChange={event => field.onChange(Number(event.target.value) || 3)} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="proxy_url"
          render={({ field }) => (
            <FormItem className="sm:col-span-2">
              <div className="flex items-center gap-2">
                <FormLabel>{t('settings.webhook.general.proxyUrl')}</FormLabel>
                <SubscriptionInfoHint content={t('settings.webhook.general.proxyUrlDescription')} />
              </div>
              <FormControl><Input {...field} value={field.value ?? ''} dir="ltr" placeholder="http://proxy.example.com:8080" /></FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </TabsContent>
  )
}

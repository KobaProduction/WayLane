import { SubscriptionInfoHint } from './subscription-info-hint'
import { withCustomVariableDefaults, type SubscriptionSettingsForm, type SubscriptionFormInput } from '../model/subscription-settings-schema'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import { Textarea } from '@/shared/ui/textarea'
import { CustomVariablesPopover, VariablesPopover } from '@/entities/subscription'
import { Clock, ExternalLink, FileCode2, Globe, HelpCircle, Link, Megaphone, Shuffle, User } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ControllerRenderProps } from 'react-hook-form'

export interface SubscriptionGeneralSettingsSectionProps {
  form: SubscriptionSettingsForm
}

type Translate = ReturnType<typeof useTranslation>['t']
type SettingsFields = SubscriptionGeneralSettingsSectionProps & { t: Translate }

function DeliveryConnectionFields({ form, t }: SettingsFields) {
  return (
    <>
      <FormField
        control={form.control}
        name="url_prefix"
        render={({ field }) => (
          <FormItem className="min-w-0 space-y-1.5">
            <FormLabel className="flex items-center gap-2 text-sm font-medium">
              <Link className="size-4 shrink-0" />
              {t('settings.subscriptions.general.urlPrefix')}
              <SubscriptionInfoHint content={t('settings.subscriptions.general.urlPrefixDescription')} />
            </FormLabel>
            <FormControl>
              <Input placeholder="https://example.com" {...field} className="font-mono text-sm" dir="ltr" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <DeliveryRefreshInterval form={form} t={t} />

      <FormField
        control={form.control}
        name="support_url"
        render={({ field }) => (
          <FormItem className="min-w-0 space-y-1.5">
            <FormLabel className="flex items-center gap-2 text-sm font-medium">
              <HelpCircle className="size-4" />
              {t('settings.subscriptions.general.supportUrl')}
              <SubscriptionInfoHint content={t('settings.subscriptions.general.supportUrlDescription')} />
            </FormLabel>
            <FormControl>
              <Input type="url" placeholder={t('settings.subscriptions.general.supportUrlPlaceholder')} {...field} className="font-mono text-sm" dir="ltr" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  )
}

function DeliveryAnnouncementFields({ form, t, customVariables }: SettingsFields & { customVariables: ReturnType<typeof withCustomVariableDefaults> }) {
  return (
    <>
      <FormField
        control={form.control}
        name="profile_title"
        render={({ field }) => (
          <FormItem className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <FormLabel className="flex items-center gap-2 text-sm font-medium">
                <User className="size-4" />
                {t('settings.subscriptions.general.profileTitle')}
              </FormLabel>
              <SubscriptionInfoHint content={t('settings.subscriptions.general.profileTitleDescription')} />
              <VariablesPopover customVariables={customVariables} />
              <CustomVariablesPopover customVariables={customVariables} />
            </div>
            <FormControl>
              <Input placeholder={t('settings.subscriptions.general.profileTitlePlaceholder')} {...field} className="text-sm" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="announce"
        render={({ field }) => (
          <FormItem className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <FormLabel className="flex items-center gap-2 text-sm font-medium">
                <Megaphone className="size-4" />
                {t('settings.subscriptions.general.announce')}
              </FormLabel>
              <SubscriptionInfoHint content={t('settings.subscriptions.general.announceDescription')} />
              <VariablesPopover customVariables={customVariables} />
              <CustomVariablesPopover customVariables={customVariables} />
            </div>
            <FormControl>
              <Textarea maxLength={128} placeholder={t('settings.subscriptions.general.announcePlaceholder')} rows={3} className="resize-none text-sm" {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="announce_url"
        render={({ field }) => (
          <FormItem className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <FormLabel className="flex items-center gap-2 text-sm font-medium">
                <ExternalLink className="size-4" />
                {t('settings.subscriptions.general.announceUrl')}
              </FormLabel>
              <SubscriptionInfoHint content={t('settings.subscriptions.general.announceUrlDescription')} />
              <VariablesPopover customVariables={customVariables} />
              <CustomVariablesPopover customVariables={customVariables} />
            </div>
            <FormControl>
              <Input placeholder={t('settings.subscriptions.general.announceUrlPlaceholder')} {...field} className="font-mono text-sm" dir="ltr" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  )
}

function DeliverySwitches({ form, t }: SettingsFields) {
  return (
    <div className="divide-y rounded-md border">
      <FormField
        control={form.control}
        name="allow_browser_config"
        render={({ field }) => (
          <FormItem className="flex items-center justify-between gap-4 px-3 py-3 sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <Globe className="size-4 shrink-0 text-muted-foreground" />
              <FormLabel className="cursor-pointer text-sm font-medium">{t('settings.subscriptions.general.allowBrowserConfig')}</FormLabel>
              <SubscriptionInfoHint content={t('settings.subscriptions.general.allowBrowserConfigDescription')} />
            </div>
            <FormControl>
              <Switch checked={field.value ?? true} onCheckedChange={field.onChange} />
            </FormControl>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="disable_sub_template"
        render={({ field }) => (
          <FormItem className="flex items-center justify-between gap-4 px-3 py-3 sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <FileCode2 className="size-4 shrink-0 text-muted-foreground" />
              <FormLabel className="cursor-pointer text-sm font-medium">{t('settings.subscriptions.general.disableSubTemplate')}</FormLabel>
              <SubscriptionInfoHint content={t('settings.subscriptions.general.disableSubTemplateDescription')} />
            </div>
            <FormControl>
              <Switch checked={field.value ?? false} onCheckedChange={field.onChange} />
            </FormControl>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="randomize_order"
        render={({ field }) => (
          <FormItem className="flex items-center justify-between gap-4 px-3 py-3 sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <Shuffle className="size-4 shrink-0 text-muted-foreground" />
              <FormLabel className="cursor-pointer text-sm font-medium">{t('settings.subscriptions.general.randomizeOrder')}</FormLabel>
              <SubscriptionInfoHint content={t('settings.subscriptions.general.randomizeOrderDescription')} />
            </div>
            <FormControl>
              <Switch checked={field.value ?? false} onCheckedChange={field.onChange} />
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  )
}

function DeliveryRefreshInterval({ form, t }: SettingsFields) {
  return (
    <FormField
      control={form.control}
      name="update_interval"
      render={({ field }) => (
         <DeliveryRefreshInput field={field} t={t} />
      )}
    />
  )
}

function DeliveryRefreshInput({ field, t }: { field: ControllerRenderProps<SubscriptionFormInput, 'update_interval'>; t: Translate }) {
  return (
    <FormItem className="min-w-0 space-y-1.5">
      <FormLabel className="flex items-center gap-2 text-sm font-medium">
        <Clock className="size-4" />
        {t('settings.subscriptions.general.updateInterval')}
        <SubscriptionInfoHint content={t('settings.subscriptions.general.updateIntervalDescription')} />
      </FormLabel>
      <FormControl>
        <div className="relative">
          <Input
            type="number"
            min="1"
            max="168"
            {...field}
            onChange={event => field.onChange(parseInt(event.target.value) || 24)}
            className="text-sm"
          />

        </div>
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

export function SubscriptionGeneralSettingsSection({ form }: SubscriptionGeneralSettingsSectionProps) {
  const { t } = useTranslation()
  const customVariables = withCustomVariableDefaults(form.watch('custom_variables'))

  return (
    <section className="space-y-5" data-testid="subscription-general-settings">
      <div className="flex items-center gap-2">
        <h3 className="text-base font-semibold">{t('settings.subscriptions.general.title')}</h3>
        <SubscriptionInfoHint content={t('settings.subscriptions.general.description')} />
      </div>

      <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
        <DeliveryConnectionFields form={form} t={t} />
        <DeliveryAnnouncementFields form={form} t={t} customVariables={customVariables} />
      </div>

      <DeliverySwitches form={form} t={t} />
    </section>
  )
}

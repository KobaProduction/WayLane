import type { SubscriptionSettingsForm } from '../model/subscription-settings-schema'
import { WireguardIcon, XrayIcon, SingboxIcon, MihomoIcon } from '@/shared/ui/format-icons'
import { FormControl, FormDescription, FormField, FormItem, FormLabel } from '@/shared/ui/form'
import { Switch } from '@/shared/ui/switch'
import { Cat, Code, GlobeLock, ListTree } from 'lucide-react'
import { useTranslation } from 'react-i18next'

export interface SubscriptionManualFormatsSectionProps {
  form: SubscriptionSettingsForm
}

const formatFields = [
  { name: 'manual_sub_request.links', icon: ListTree, label: 'links' },
  { name: 'manual_sub_request.links_base64', icon: Code, label: 'linksBase64' },
  { name: 'manual_sub_request.xray', icon: XrayIcon, label: 'xray' },
  { name: 'manual_sub_request.wireguard', icon: WireguardIcon, label: 'wireguard' },
  { name: 'manual_sub_request.sing_box', icon: SingboxIcon, label: 'singBox' },
  { name: 'manual_sub_request.clash', icon: Cat, label: 'clash' },
  { name: 'manual_sub_request.clash_meta', icon: MihomoIcon, label: 'clashMeta' },
  { name: 'manual_sub_request.outline', icon: GlobeLock, label: 'outline' },
] as const

function ManualFormatSwitch({ form, item }: SubscriptionManualFormatsSectionProps & { item: typeof formatFields[number] }) {
  const { t } = useTranslation()
  const Icon = item.icon
  return (
        <FormField
          control={form.control}
          name={item.name}
          render={({ field }) => (
            <FormItem className="bg-card hover:bg-accent/50 flex flex-row items-center justify-between space-y-0 rounded-lg border p-3 transition-colors sm:p-4">
              <div className="space-y-0.5">
                <FormLabel className="flex cursor-pointer items-center gap-2 text-xs font-medium sm:text-sm">
                  <Icon className="h-4 w-4" />
                  {t(`settings.subscriptions.formats.${item.label}`)}
                </FormLabel>
                <FormDescription className="text-muted-foreground text-xs">{t(`settings.subscriptions.formats.${item.label}Description`)}</FormDescription>
              </div>
              <FormControl>
                <Switch checked={field.value} onCheckedChange={field.onChange} />
              </FormControl>
            </FormItem>
          )}
        />
  )
}

export function SubscriptionManualFormatsSection({ form }: SubscriptionManualFormatsSectionProps) {
  const { t } = useTranslation()

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 text-base font-semibold sm:text-lg">{t('settings.subscriptions.formats.title')}</h3>
        <p className="text-muted-foreground text-xs sm:text-sm">{t('settings.subscriptions.formats.description')}</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 lg:gap-6">
        {formatFields.map(item => <ManualFormatSwitch key={item.name} form={form} item={item} />)}
      </div>
    </div>
  )
}

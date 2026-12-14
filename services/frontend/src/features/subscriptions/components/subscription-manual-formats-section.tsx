import type { SubscriptionFormInput, SubscriptionSettingsForm } from './subscription-settings-schema'
import type { ReactNode } from 'react'
import { SubscriptionInfoHint } from './subscription-info-hint'
import { WireguardIcon, XrayIcon, SingboxIcon, MihomoIcon } from '@/components/icons/format-icons'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Cat, Code, GlobeLock, ListTree } from 'lucide-react'
import { useTranslation } from 'react-i18next'

type FormatKey = keyof NonNullable<SubscriptionFormInput['manual_sub_request']>
type FormatOption = { key: FormatKey; label: string; description: string; icon: ReactNode }

export interface SubscriptionManualFormatsSectionProps {
  form: SubscriptionSettingsForm
}

const formats: FormatOption[] = [
  { key: 'links', label: 'links', description: 'linksDescription', icon: <ListTree className="size-4" /> },
  { key: 'links_base64', label: 'linksBase64', description: 'linksBase64Description', icon: <Code className="size-4" /> },
  { key: 'xray', label: 'xray', description: 'xrayDescription', icon: <XrayIcon className="size-4" /> },
  { key: 'wireguard', label: 'wireguard', description: 'wireguardDescription', icon: <WireguardIcon className="size-4" /> },
  { key: 'sing_box', label: 'singBox', description: 'singBoxDescription', icon: <SingboxIcon className="size-4" /> },
  { key: 'clash', label: 'clash', description: 'clashDescription', icon: <Cat className="size-4" /> },
  { key: 'clash_meta', label: 'clashMeta', description: 'clashMetaDescription', icon: <MihomoIcon className="size-4" /> },
  { key: 'outline', label: 'outline', description: 'outlineDescription', icon: <GlobeLock className="size-4" /> },
]

export function SubscriptionManualFormatsSection({ form }: SubscriptionManualFormatsSectionProps) {
  const { t } = useTranslation()
  const manualFormats = form.watch('manual_sub_request')

  return (
    <section className="space-y-4" data-testid="subscription-manual-formats">
      <div className="flex items-center gap-2">
        <h3 className="text-base font-semibold">{t('settings.subscriptions.formats.title')}</h3>
        <SubscriptionInfoHint content={t('settings.subscriptions.formats.description')} />
      </div>
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('settings.subscriptions.formats.format', { defaultValue: 'Format' })}</TableHead>
              <TableHead className="w-[120px] text-right">{t('enabled', { defaultValue: 'Enabled' })}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {formats.map(format => {
              const label = t(`settings.subscriptions.formats.${format.label}`)
              const enabled = manualFormats?.[format.key] ?? true
              return (
                <TableRow key={format.key}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground">{format.icon}</span>
                      <span className="font-medium">{label}</span>
                      <SubscriptionInfoHint content={t(`settings.subscriptions.formats.${format.description}`)} />
                    </div>
                  </TableCell>
                  <TableCell className="text-right">
                    <Switch
                      checked={enabled}
                      onCheckedChange={checked => form.setValue(`manual_sub_request.${format.key}`, checked, { shouldDirty: true, shouldValidate: true })}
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

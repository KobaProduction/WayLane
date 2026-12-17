import { HeaderListEditor } from './header-list-editor'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Switch } from '@/shared/ui/switch'
import { CustomVariablesPopover } from '@/entities/subscription'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { GlobeLock, Info } from 'lucide-react'
import { type ControllerRenderProps, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { type HostFormValues } from '@/entities/host'
import { ArrayInput } from './array-input'

interface HostNetworkFieldsProps {
  form: UseFormReturn<HostFormValues>
}

function HttpHeaders({ form }: HostNetworkFieldsProps) {
  const { t } = useTranslation()
  const name = 'http_headers'
  return <HeaderListEditor
    label={t('hostsDialog.httpHeaders')} values={form.watch(name)}
    read={() => form.getValues(name)} write={next => form.setValue(name, next, { shouldDirty: true, shouldTouch: true })}
    parse={value => value} display={value => value || ''} firstIndex={1}
    namePlaceholder={t('hostsDialog.headersName')} valuePlaceholder={t('hostsDialog.headersValue')}
    addTitle={t('hostsDialog.addHeader')} removeTitle={t('hostsDialog.removeHeader')}
  />
}

function NetworkPathInput({ field }: { field: ControllerRenderProps<HostFormValues, 'path'> }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isMobile = useIsMobile()
  const infoPopoverSide = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  const infoPopoverAlign = isMobile ? 'center' : 'start'
  return (
    <FormItem>
      <div className="flex items-center gap-2">
        <FormLabel>{t('hostsDialog.path')}</FormLabel>
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
              <Info className="text-muted-foreground h-4 w-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={infoPopoverSide} align={infoPopoverAlign} sideOffset={5}>
            <p className="text-muted-foreground text-[11px]">{t('hostsDialog.path.info')}</p>
          </PopoverContent>
        </Popover>
        <CustomVariablesPopover />
      </div>
      <FormControl>
        <Input placeholder="Path (e.g. /xray)" {...field} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

export function HostNetworkFields({ form }: HostNetworkFieldsProps) {
  const { t } = useTranslation()

  return (
    <AccordionItem className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="network">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <GlobeLock className="h-4 w-4" />
          <span>{t('hostsDialog.networkSettings')}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2">
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <FormField
              control={form.control}
              name="host"
              render={({ field }) => {
                const infoContent = (
                  <div className="space-y-1.5">
                    <p className="text-muted-foreground text-[11px]">{t('hostsDialog.host.info')}</p>
                    <p className="text-muted-foreground text-[11px]">{t('hostsDialog.host.multiHost')}</p>
                    <p className="text-muted-foreground text-[11px]">{t('hostsDialog.host.wildcard')}</p>
                  </div>
                )

                return <ArrayInput field={field} placeholder="example.com" label={t('hostsDialog.host')} infoContent={infoContent} customVariablesTrigger={<CustomVariablesPopover />} />
              }}
            />
            <FormField
              control={form.control}
              name="path"
              render={({ field }) => <NetworkPathInput field={field} />}
            />
          </div>

          <FormField
            control={form.control}
            name="random_user_agent"
            render={({ field }) => (
              <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
                <div className="space-y-0.5">
                  <FormLabel className="text-base">{t('hostsDialog.randomUserAgent')}</FormLabel>
                </div>
                <FormControl>
                  <div onClick={e => e.stopPropagation()}>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </div>
                </FormControl>
              </FormItem>
            )}
          />

          <HttpHeaders form={form} />
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}

import type { ControllerRenderProps } from 'react-hook-form'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { Info, Route } from 'lucide-react'
import { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { type HostFormValues } from '@/entities/host'

interface HostRoutingFieldsProps {
  form: UseFormReturn<HostFormValues>
}

function RouteFieldValue({ field }: { field: ControllerRenderProps<HostFormValues, 'vless_route'> }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isMobile = useIsMobile()
  const infoPopoverSide = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  const infoPopoverAlign = isMobile ? 'center' : 'start'
  return (
  <FormItem>
    <div className="flex items-center gap-2">
      <FormLabel>{t('hostsDialog.vlessRoute')}</FormLabel>
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
            <Info className="text-muted-foreground h-4 w-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={infoPopoverSide} align={infoPopoverAlign} sideOffset={5}>
          <p className="text-muted-foreground text-[11px]">{t('hostsDialog.vlessRoute.info')}</p>
        </PopoverContent>
      </Popover>
    </div>
    <FormControl>
      <Input
        placeholder={t('hostsDialog.vlessRoutePlaceholder')}
        maxLength={4}
        value={field.value ?? ''}
        onChange={e => {
          const normalized = e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 4)
          field.onChange(normalized)
        }}
      />
    </FormControl>
    <FormMessage />
  </FormItem>
  )
}

export function HostRoutingFields({ form }: HostRoutingFieldsProps) {
  const { t } = useTranslation()

  return (
    <AccordionItem className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="routing">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Route className="h-4 w-4" />
          <span>{t('hostsDialog.routingSettings')}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2">
        <FormField
          control={form.control}
          name="vless_route"
          render={({ field }) => <RouteFieldValue field={field} />}
        />
      </AccordionContent>
    </AccordionItem>
  )
}

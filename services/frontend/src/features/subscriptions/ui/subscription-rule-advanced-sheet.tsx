import { ResponseHeaderRow } from './response-header-row'
import { withCustomVariableDefaults, type SubscriptionSettingsForm } from '../model/subscription-settings-schema'
import { Button } from '@/shared/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/shared/ui/sheet'
import { CustomVariablesPopover, VariablesList } from '@/entities/subscription'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { cn } from '@/shared/lib/utils'
import { Info, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'

export interface SubscriptionRuleAdvancedSheetProps {
  form: SubscriptionSettingsForm
  ruleIndex: number
  rowId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function SubscriptionRuleAdvancedSheet({ form, ruleIndex, rowId, open, onOpenChange }: SubscriptionRuleAdvancedSheetProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()

  const responseHeaders = (form.watch(`rules.${ruleIndex}.response_headers`) || {}) as Record<string, string>
  const responseHeaderEntries = Object.entries(responseHeaders)
  const responseHeaderCount = responseHeaderEntries.length

  const addResponseHeader = () => {
    const nextKey = `x-header-${Object.keys(responseHeaders).length + 1}`
    form.setValue(
      `rules.${ruleIndex}.response_headers`,
      {
        ...responseHeaders,
        [nextKey]: '',
      },
      { shouldDirty: true },
    )
  }

  const updateResponseHeaderName = (currentKey: string, nextKey: string) => {
    const updatedHeaders = Object.fromEntries(responseHeaderEntries.map(([headerKey, headerValue]) => [headerKey === currentKey ? nextKey : headerKey, headerValue]))
    form.setValue(`rules.${ruleIndex}.response_headers`, updatedHeaders, { shouldDirty: true })
  }

  const updateResponseHeaderValue = (headerKey: string, value: string) => {
    form.setValue(
      `rules.${ruleIndex}.response_headers`,
      {
        ...responseHeaders,
        [headerKey]: value,
      },
      { shouldDirty: true },
    )
  }

  const removeResponseHeader = (headerKey: string) => {
    const updatedHeaders = { ...responseHeaders }
    delete updatedHeaders[headerKey]
    form.setValue(`rules.${ruleIndex}.response_headers`, updatedHeaders, { shouldDirty: true })
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={dir === 'rtl' ? 'left' : 'right'} className={cn('flex h-full max-h-screen w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-lg')} onOpenAutoFocus={e => e.preventDefault()}>
        <SheetHeader className="flex flex-shrink-0 flex-col space-y-1 border-b px-6 pe-14 pt-6 pb-4 text-start">
          <SheetTitle>{t('settings.subscriptions.rules.advancedTitle')}</SheetTitle>
          <SheetDescription>{t('settings.subscriptions.rules.advancedDescription')}</SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-4">
          <div className="space-y-4">
            <HeaderVariablesToolbar form={form} dir={dir} />

            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" onClick={addResponseHeader}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                {t('settings.subscriptions.rules.addHeader')}
              </Button>
            </div>

            <div className="max-h-[min(50dvh,24rem)] space-y-3 overflow-y-auto p-px">
              {responseHeaderCount > 0 ? (
          responseHeaderEntries.map(([headerKey, headerValue], index) => (
            <ResponseHeaderRow key={`${rowId}-header-${index}`} headerKey={headerKey} headerValue={headerValue}
              updateResponseHeaderName={updateResponseHeaderName} updateResponseHeaderValue={updateResponseHeaderValue}
              removeResponseHeader={removeResponseHeader}
              nameLabel={t('settings.subscriptions.rules.headerName')} valueLabel={t('settings.subscriptions.rules.headerValue')} />
          ))
              ) : (
                <div className="border-border/70 rounded-lg border border-dashed px-4 py-8 text-center">
                  <p className="text-foreground text-sm font-medium">{t('settings.subscriptions.rules.responseHeaders')}</p>
                  <p className="text-muted-foreground mt-1 text-sm">{t('settings.subscriptions.rules.responseHeadersDescription')}</p>
                </div>
              )}
            </div>
          </div>
        </div>

        <SheetFooter className="flex-shrink-0 border-t px-6 py-4">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('close', { defaultValue: 'Close' })}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function HeaderVariablesToolbar({ form, dir }: { form: SubscriptionSettingsForm; dir: ReturnType<typeof useDirDetection> }) {
  const { t } = useTranslation()
  const customVariables = withCustomVariableDefaults(form.watch('custom_variables'))
  const isMobile = useIsMobile()
  const infoPopoverSide = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  const infoPopoverAlign = isMobile ? 'center' : 'start'
  return (
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-foreground text-sm font-medium">{t('settings.subscriptions.rules.responseHeaders')}</p>
                <p className="text-muted-foreground mt-0.5 text-sm">{t('settings.subscriptions.rules.responseHeadersDescription')}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Popover>
                  <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0">
                      <Info className="text-muted-foreground h-4 w-4" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={infoPopoverSide} align={infoPopoverAlign} sideOffset={5}>
                    <div className="space-y-1.5">
                      <h4 className="mb-2 text-[11px] font-medium">{t('hostsDialog.variables.title')}</h4>
                      <div className="max-h-[60vh] space-y-1 overflow-y-auto pr-1">
                        <VariablesList includeProfileTitle={true} includeFormat={true} />
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>
                <CustomVariablesPopover customVariables={customVariables} side={infoPopoverSide} align={infoPopoverAlign} sideOffset={5} />
              </div>
            </div>
  )
}

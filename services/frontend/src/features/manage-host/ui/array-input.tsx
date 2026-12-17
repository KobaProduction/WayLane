import useDirDetection from '@/shared/lib/use-dir-detection'
import { Button } from '@/shared/ui/button'
import { StringArrayPopoverInput } from '@/shared/ui/string-array-popover-input'
import { FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { Info } from 'lucide-react'
import { memo } from 'react'
import { useTranslation } from 'react-i18next'

// Reusable ArrayInput wrapper backed by shared popover-array component
interface ArrayInputProps {
  field: any
  placeholder: string
  label: string
  infoContent?: React.ReactNode
  customVariablesTrigger?: React.ReactNode
}

export const ArrayInput = memo<ArrayInputProps>(({ field, placeholder, label, infoContent, customVariablesTrigger }) => {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isMobile = useIsMobile()

  return (
    <FormItem className="min-w-0">
      <div className="flex items-center gap-2">
        <FormLabel>{label}</FormLabel>
        {infoContent && (
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
                <Info className="text-muted-foreground h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={isMobile ? 'bottom' : 'top'} align={dir === 'rtl' ? 'end' : 'start'} sideOffset={5}>
              <div className="space-y-1.5">
                <h4 className="mb-2 text-[11px] font-medium">{t('hostsDialog.variables.title')}</h4>
                <div className="max-h-[60vh] space-y-1 overflow-y-auto pr-1">{infoContent}</div>
              </div>
            </PopoverContent>
          </Popover>
        )}
        {customVariablesTrigger}
      </div>
      <StringArrayPopoverInput
        value={Array.isArray(field.value) ? field.value : []}
        onChange={(next: string[]) => field.onChange(next)}
        placeholder={placeholder}
        addPlaceholder={t('arrayInput.addPlaceholder')}
        addButtonLabel={t('arrayInput.addButton')}
        itemsLabel={t('arrayInput.items')}
        emptyMessage={t('arrayInput.noItems')}
        duplicateErrorMessage={t('arrayInput.duplicateError')}
        clickToEditTitle={t('arrayInput.clickToEdit')}
        editItemTitle={t('arrayInput.editItem')}
        removeItemTitle={t('arrayInput.removeItem')}
        saveEditTitle={t('arrayInput.saveEdit')}
        cancelEditTitle={t('arrayInput.cancelEdit')}
      />
      <FormMessage />
    </FormItem>
  )
})

ArrayInput.displayName = 'ArrayInput'

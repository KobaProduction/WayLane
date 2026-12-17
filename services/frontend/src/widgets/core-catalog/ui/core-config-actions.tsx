import useDirDetection from '@/shared/lib/use-dir-detection'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { FormControl, FormField, FormItem, FormLabel } from '@/shared/ui/form'
import { LoaderButton } from '@/shared/ui/loader-button'
import { cn } from '@/shared/lib/utils'
import { useTranslation } from 'react-i18next'
import { type CoreConfigModalProps } from '../model/core-modal-model'

export function CoreDiscardDialog({ discardChangesOpen, setDiscardChangesOpen, confirmDiscardChanges }: { discardChangesOpen: boolean; setDiscardChangesOpen: (open: boolean) => void; confirmDiscardChanges: () => void }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  return (
    <AlertDialog open={discardChangesOpen} onOpenChange={setDiscardChangesOpen}>
      <AlertDialogContent dir={dir}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('coreConfigModal.discardChangesTitle', { defaultValue: 'Discard changes?' })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('coreConfigModal.discardChangesDescription', {
              defaultValue: 'Your unsaved kernel configuration changes will be lost if you close this editor.',
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={confirmDiscardChanges}>{t('coreEditor.leave', { defaultValue: 'Leave' })}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function CoreConfigActions({ form, editingCore, saveBlockedReason, onRetry, isRetrying, handleDialogOpenChange, isSaving, canSave }: Pick<CoreConfigModalProps, 'form' | 'editingCore' | 'saveBlockedReason' | 'onRetry' | 'isRetrying'> & { handleDialogOpenChange: (open: boolean) => void; isSaving: boolean; canSave: boolean }) {
  const { t } = useTranslation()
  return (
    <div className={cn('flex items-center gap-2', editingCore ? 'justify-between' : 'justify-end')}>
      {editingCore && (
        <FormField
          control={form.control}
          name="restart_nodes"
          render={({ field }) => (
            <FormItem className="flex flex-row-reverse items-center gap-2">
              <FormControl>
                <Checkbox checked={field.value} onCheckedChange={field.onChange} />
              </FormControl>
              <FormLabel className="!m-0 text-sm">{t('coreConfigModal.restartNodes')}</FormLabel>
            </FormItem>
          )}
        />
      )}

      {saveBlockedReason && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        <span>{saveBlockedReason}</span>
        {onRetry && <Button type="button" size="sm" variant="outline" onClick={onRetry} disabled={isRetrying}>{t('nodes.infrastructure.refresh')}</Button>}
      </div>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => handleDialogOpenChange(false)} disabled={isSaving}>
          {t('cancel')}
        </Button>
        <LoaderButton
          type="submit"
          disabled={!canSave || isSaving || form.formState.isSubmitting}
          isLoading={isSaving}
          loadingText={editingCore ? t('modifying') : t('creating')}
        >
          {editingCore ? t('modify') : t('create')}
        </LoaderButton>
      </div>
    </div>
  )
}

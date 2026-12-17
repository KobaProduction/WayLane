import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import type { ThresholdCrud } from '../model/use-threshold-crud'

export function ThresholdDialogs({ model }: { model: ThresholdCrud }) {
  const { t } = useTranslation()
  const {
    editorOpen, setEditorOpen, editingIndex, title, description, min, max, draftValue, setDraftValue, valueError, setValueError, saveValue,
    detailRow, setDetailRow, unit, deleteIndex, setDeleteIndex, openEdit, removeValue,
  } = model
  return <>
    <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editingIndex === null ? t('subscriptionAccess.ui.notifications.triggers.add') : t('subscriptionAccess.ui.notifications.triggers.edit')}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <label className="block space-y-1.5 text-sm">
          <span>{title}</span>
          <Input
            type="number"
            min={min}
            max={max}
            step={1}
            value={draftValue}
            onChange={event => { setDraftValue(event.target.value); setValueError('') }}
          />
          {valueError && <span className="text-xs text-destructive">{valueError}</span>}
        </label>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>{t('cancel')}</Button>
          <Button type="button" onClick={saveValue}>{t('save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={detailRow !== null} onOpenChange={open => { if (!open) setDetailRow(null) }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        {detailRow && (
          <div className="rounded-md border px-3 py-3 text-sm">
            <p className="text-muted-foreground">{t('subscriptionAccess.ui.notifications.triggers.value', { defaultValue: 'Threshold' })}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums">{detailRow.value} {unit}</p>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setDetailRow(null)}>{t('subscriptionAccess.ui.close')}</Button>
          <Button type="button" variant="destructive" onClick={() => { setDeleteIndex(detailRow?.index ?? null); setDetailRow(null) }}>{t('delete')}</Button>
          <Button type="button" onClick={() => detailRow && openEdit(detailRow.index)}>{t('edit')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={deleteIndex !== null} onOpenChange={open => { if (!open) setDeleteIndex(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('subscriptionAccess.ui.notifications.triggers.deleteTitle', { defaultValue: 'Delete threshold?' })}</AlertDialogTitle>
          <AlertDialogDescription>{t('subscriptionAccess.ui.notifications.triggers.deleteConfirm', { defaultValue: 'This threshold will be removed from the unsaved configuration.' })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={removeValue}>{t('delete')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

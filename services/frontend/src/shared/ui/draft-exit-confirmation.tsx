import type { DraftExit } from '@/shared/lib/use-draft-exit'
import { useTranslation } from 'react-i18next'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from './alert-dialog'

export function DraftExitConfirmation({ exit }: { exit: DraftExit }) {
  const { t } = useTranslation()
  const { busy } = exit
  return (
    <AlertDialog open={exit.confirming} onOpenChange={open => { if (!open) exit.stay() }}>
      <AlertDialogContent onCloseAutoFocus={event => { event.preventDefault(); exit.restoreDraftFocus() }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(busy ? 'draftExit.savingTitle' : 'draftExit.discardTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t(busy ? 'draftExit.savingDescription' : 'draftExit.discardDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('draftExit.stay')}</AlertDialogCancel>
          {!busy && <AlertDialogAction variant="destructive" onClick={event => { event.preventDefault(); exit.discard() }}>{t('draftExit.discard')}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

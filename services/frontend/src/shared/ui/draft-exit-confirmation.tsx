import type { DraftExit } from '@/shared/lib/use-draft-exit'
import { useTranslation } from 'react-i18next'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from './alert-dialog'

type DraftExitCopy = { savingTitle: string; savingDescription: string; discardTitle: string; discardDescription: string }

export function DraftExitConfirmation({ exit, copy }: { exit: DraftExit; copy: DraftExitCopy }) {
  const { t } = useTranslation()
  const { busy } = exit
  return (
    <AlertDialog open={exit.confirming} onOpenChange={open => { if (!open) exit.stay() }}>
      <AlertDialogContent onCloseAutoFocus={event => { event.preventDefault(); exit.restoreDraftFocus() }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{busy ? copy.savingTitle : copy.discardTitle}</AlertDialogTitle>
          <AlertDialogDescription>{busy ? copy.savingDescription : copy.discardDescription}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('draftExit.stay')}</AlertDialogCancel>
          {!busy && <AlertDialogAction variant="destructive" onClick={event => { event.preventDefault(); exit.discard() }}>{t('draftExit.discard')}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

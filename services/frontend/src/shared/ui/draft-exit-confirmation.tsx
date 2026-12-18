import type { DraftExit } from '@/shared/lib/use-draft-exit'
import { useTranslation } from 'react-i18next'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from './alert-dialog'

type DraftExitCopy = { savingTitle: string; savingDescription: string; discardTitle: string; discardDescription: string }

export function DraftExitConfirmation({ exit, copy }: { exit: DraftExit; copy?: DraftExitCopy }) {
  const { t } = useTranslation()
  const { busy } = exit
  return (
    <AlertDialog open={exit.confirming} onOpenChange={open => { if (!open) exit.stay() }}>
      <AlertDialogContent onCloseAutoFocus={event => { event.preventDefault(); exit.restoreDraftFocus() }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{draftTitle(busy, copy, t)}</AlertDialogTitle>
          <AlertDialogDescription>{draftDescription(busy, copy, t)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('draftExit.stay')}</AlertDialogCancel>
          {!busy && <AlertDialogAction variant="destructive" onClick={event => { event.preventDefault(); exit.discard() }}>{t('draftExit.discard')}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

type Translate = ReturnType<typeof useTranslation>['t']

function draftTitle(busy: boolean, copy: DraftExitCopy | undefined, t: Translate) {
  return busy ? copy?.savingTitle ?? t('draftExit.savingTitle') : copy?.discardTitle ?? t('draftExit.discardTitle')
}

function draftDescription(busy: boolean, copy: DraftExitCopy | undefined, t: Translate) {
  return busy ? copy?.savingDescription ?? t('draftExit.savingDescription') : copy?.discardDescription ?? t('draftExit.discardDescription')
}

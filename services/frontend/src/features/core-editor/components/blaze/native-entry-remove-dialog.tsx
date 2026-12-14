import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export type NativeEntryToRemove = { kind: 'listener' | 'group'; name: string }

/** One explicit native deletion confirmation shared by both PasarGuard lists. */
export function NativeEntryRemoveDialog({ target, onClose, onStage }: {
  target: NativeEntryToRemove | null
  onClose: () => void
  onStage: (target: NativeEntryToRemove) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, string>) => t(`coreEditor.blaze.${key}`, values)
  const [pending, setPending] = useState(false)

  async function remove() {
    if (!target || pending) return
    setPending(true)
    try {
      if (await onStage(target)) {
        toast.success(tr('draftStaged'))
        onClose()
      }
    } finally { setPending(false) }
  }

  return <AlertDialog open={target !== null} onOpenChange={open => { if (!open && !pending) onClose() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{tr('nativeEntryRemoveTitle', { name: target?.name ?? '' })}</AlertDialogTitle>
        <AlertDialogDescription>{tr('nativeEntryRemoveDescription')}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={pending} onClick={event => {
          event.preventDefault()
          void remove()
        }}>{tr('nativeEntryRemove')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

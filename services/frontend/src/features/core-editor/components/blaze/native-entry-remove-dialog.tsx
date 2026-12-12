import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { $fetch } from '@/service/http'

export type NativeEntryToRemove = { kind: 'listener' | 'group'; name: string }

/** One revisioned, explicit native deletion flow for both PasarGuard lists.
 * No decrypted content is read by this dialog. The server verifies all
 * protected bindings, published listeners and outgoing route references. */
export function NativeEntryRemoveDialog({ configId, revision, target, onClose, onDeleted }: {
  configId: string
  revision: number
  target: NativeEntryToRemove | null
  onClose: () => void
  onDeleted: () => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, string>) => t(`coreEditor.blaze.${key}`, values)
  const [pending, setPending] = useState(false)

  async function remove() {
    if (!target || pending) return
    setPending(true)
    try {
      await $fetch(`/api/core-configurations/blazecore/${configId}/native-entries/${target.kind}/${encodeURIComponent(target.name)}?expected_revision=${revision}`, {
        method: 'DELETE',
      })
      toast.success(tr('nativeEntryRemoved'))
      onDeleted()
    } catch (reason) {
      const status = (reason as { status?: number }).status
      toast.error(status === 409 ? tr('nativeConflict') :
        status === 422 ? tr('nativeEntryRemoveBlocked') : tr('nativeEntryRemoveFailed'))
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

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/shared/ui/alert-dialog'

export type EntryDependencies = Record<string, { kind: string; name: string }[]>

export function dependenciesFor(dependencies: EntryDependencies | undefined, name: string) {
  const values = dependencies?.[name]
  return Array.isArray(values) ? values : []
}

export type NativeEntryToRemove = { kind: 'listener' | 'group'; name: string }

/** One explicit native deletion confirmation shared by both shared lists. */
export function NativeEntryRemoveDialog({ target, onClose, onStage, dependencies }: {
  dependencies?: EntryDependencies
  target: NativeEntryToRemove | null
  onClose: () => void
  onStage: (target: NativeEntryToRemove) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, string>) => t(`coreEditor.blaze.${key}`, values)
  const [pending, setPending] = useState(false)

  const uses = target ? dependenciesFor(dependencies, target.name) : []

  async function remove() {
    if (!target || pending || uses.length) return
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
        <AlertDialogDescription>{tr(uses.length ? 'unlinkFirst' : 'nativeEntryRemoveDescription')}</AlertDialogDescription>
        {uses.length > 0 && <ul className="max-h-60 space-y-1 overflow-y-auto rounded-md border p-3 text-sm">
          {uses.map((item, index) => <li key={index} className="break-all">
            <span className="text-muted-foreground">{tr(`dependency_${item.kind}`)} · </span>{item.name}
          </li>)}
        </ul>}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={pending || uses.length > 0} onClick={event => {
          event.preventDefault()
          void remove()
        }}>{tr('nativeEntryRemove')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

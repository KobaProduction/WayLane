import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
import { useLibraryMutation, type LibraryDialogProps } from '../model/use-library-mutation'
import { SavedRemovalStatus, useRemovalChecks } from './saved-removal-guard'
import { SavedDocumentVersion } from './saved-document-version'

export function LibraryDialog(props: LibraryDialogProps) {
  const { action, close, canReadNodes } = props
  const { t } = useTranslation()
  const mutation = useLibraryMutation(props)
  const [name, setName] = useState(() => action.kind === 'copy' ? t('coreConfigurations.copyName', { name: action.item.name }) : '')
  const removing = action.kind === 'delete'
  const targets = removing ? action.items.flatMap(item => item.saved ? [item.saved] : []) : []
  const checks = useRemovalChecks(targets, canReadNodes)
  const blocked = checks.findIndex(check => check.state !== 'unassigned')
  const allowed = !mutation.isPending && (removing ? blocked === -1 : !!name.trim() && name.trim().length <= 128)
  return <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) close() }}>
    <DialogContent className="max-w-md">
      <DialogHeader>
        <DialogTitle>{t(removing ? 'vpnLibrary.removeTitle' : 'duplicate')}</DialogTitle>
        <DialogDescription className="break-words">
          {removing ? t('vpnLibrary.removePrompt', { count: action.items.length }) : action.item.name}
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (allowed) mutation.mutate(name) }}>
        {removing ? <ul className="max-h-40 list-inside list-disc overflow-auto break-words text-sm">
          {action.items.map(item => <li key={item.id}>{item.name}
            {item.saved && <div><SavedDocumentVersion item={item.saved} /></div>}
          </li>)}
        </ul> : <label className="block space-y-1 text-sm"><span>{t('name')}</span>
          <Input autoFocus maxLength={128} value={name} disabled={mutation.isPending} onChange={event => setName(event.target.value)} />
        </label>}
        {removing && mutation.data?.length ? <p role="alert" className="text-sm text-destructive">{t('vpnLibrary.removeFailed')}</p> : null}
        {blocked >= 0 && <div className="max-h-44 overflow-auto break-words">
          {targets.length > 1 && <strong>{targets[blocked].name}</strong>}
          <SavedRemovalStatus guard={checks[blocked]} />
        </div>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={close}>{t('cancel')}</Button>
          <LoaderButton type="submit" variant={removing ? 'destructive' : 'default'} disabled={!allowed} isLoading={mutation.isPending}>
            {t(removing ? 'delete' : 'duplicate')}
          </LoaderButton>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

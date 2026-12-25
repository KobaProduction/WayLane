import type { FormEventHandler, ReactNode } from 'react'
import { ListTodo, Network, Pencil } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { LoaderButton } from '@/shared/ui/loader-button'

type HostEditorDialogProps = {
  kind: 'classic' | 'balancer'
  open: boolean
  editing: boolean
  saving: boolean
  valid: boolean
  onClose: () => void
  onSubmit: FormEventHandler<HTMLFormElement>
  children: ReactNode
}

export function HostEditorDialog({ kind, open, editing, saving, valid, onClose, onSubmit, children }: HostEditorDialogProps) {
  const { t } = useTranslation()
  const grouped = kind === 'balancer'
  const Icon = grouped ? Network : editing ? Pencil : ListTodo
  const title = grouped ? (editing ? 'hostBalancer.editGroup' : 'hostBalancer.newGroup')
    : (editing ? 'editHost.title' : 'hostsDialog.addHost')
  return <Dialog open={open} onOpenChange={value => { if (!value && !saving) onClose() }}>
    <DialogContent className="max-h-[94dvh] max-w-2xl grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] p-4 sm:p-6"
      onOpenAutoFocus={event => { if (!grouped) event.preventDefault() }}>
      <DialogHeader className="pe-6">
        <DialogTitle className="flex items-center gap-2"><Icon className="size-5 shrink-0" />{t(title)}</DialogTitle>
        <DialogDescription className={grouped ? undefined : 'sr-only'}>
          {t(grouped ? 'hostBalancer.description' : 'manageHosts')}
        </DialogDescription>
      </DialogHeader>
      <form className="flex min-h-0 flex-col gap-4" onSubmit={onSubmit}>
        <div className="min-h-0 space-y-4 overflow-y-auto p-1">{children}</div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t('cancel')}</Button>
          <LoaderButton type="submit" disabled={!valid || saving} isLoading={saving} loadingText={t(editing ? 'modifying' : 'creating')}>
            {t(editing ? 'save' : 'create')}
          </LoaderButton>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  createBalancer, deleteBalancer, getListBalancersQueryKey, listBalancers, updateBalancer,
  type BalancerDetails, type BalancerInput, type BaseHost,
} from '@/shared/api/generated'
import { Button } from '@/shared/ui/button'
import { Network, Pencil, Trash2 } from 'lucide-react'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/shared/ui/alert-dialog'
import { BalancerEditor } from './balancer-editor'

type PanelProps = {
  hosts: BaseHost[]
  canCreate: boolean
  canUpdate: boolean
  creating: boolean
  onClose: () => void
}
type Command = { kind: 'save'; id: number | null; body: BalancerInput } | { kind: 'delete'; id: number }

async function persist(command: Command) {
  if (command.kind === 'delete') return void await deleteBalancer(command.id)
  if (command.id === null) await createBalancer(command.body)
  else await updateBalancer(command.id, command.body)
}

function BalancerRow({ item, canUpdate, busy, edit, remove }: {
  item: BalancerDetails; canUpdate: boolean; busy: boolean; edit: () => void; remove: () => void
}) {
  const { t } = useTranslation()
  return <li className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
    <div className="min-w-0 flex-1"><p className="truncate font-medium">{item.name}{item.is_disabled && ' (' + t('disabled') + ')'}</p>
      <p className="text-muted-foreground text-xs">{[
        t('hostBalancer.count', { count: item.host_ids.length }), t('hostBalancer.' + (item.strategy ?? 'roundRobin')),
        item.hide_members && t('hostBalancer.hidden'),
      ].filter(Boolean).join(' · ')}</p>
    </div>
    {canUpdate && <div className="flex gap-2">
      <Button type="button" size="icon" variant="ghost" aria-label={t('edit')} disabled={busy} onClick={edit}><Pencil /></Button>
      <Button type="button" size="icon" variant="ghost" aria-label={t('delete')} className="text-destructive" disabled={busy} onClick={remove}><Trash2 /></Button>
    </div>}
  </li>
}

function useBalancerCommands(onClose: () => void) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const [editing, edit] = useState<BalancerDetails | null>(null)
  const [removing, remove] = useState<BalancerDetails | null>(null)
  const close = () => { edit(null); remove(null); onClose() }
  const mutation = useMutation({
    mutationFn: persist, retry: false,
    onSuccess: async () => {
      close()
      toast.success(t('operationSuccess'))
      await cache.invalidateQueries({ queryKey: getListBalancersQueryKey() })
    },
    onError: () => toast.error(t('hostBalancer.requestFailed')),
  })
  return { editing, edit, removing, remove, close, mutation }
}

export default function HostBalancerPanel({ hosts, canCreate, canUpdate, creating, onClose }: PanelProps) {
  const { t } = useTranslation()
  const list = useQuery({ queryKey: getListBalancersQueryKey(), queryFn: ({ signal }) => listBalancers({ signal }), retry: false })
  const { editing, edit, removing, remove, close, mutation } = useBalancerCommands(onClose)
  const open = editing ? canUpdate : creating && canCreate
  return <div className="space-y-4">
    {list.isPending && <p role="status">{t('loading')}</p>}
    {list.isError && <div role="alert" className="space-y-2"><p>{t('hostBalancer.requestFailed')}</p>
      <Button type="button" size="sm" variant="outline" disabled={list.isFetching} onClick={() => void list.refetch()}>
        {t('subscriptionOperator.refresh')}
      </Button></div>}
    {list.data?.length === 0 && <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-10 text-center">
      <Network className="text-muted-foreground mb-1 size-6" />
      <p className="text-sm font-medium">{t('hostBalancer.empty')}</p>
      <p className="text-muted-foreground max-w-sm text-sm">{t('hostBalancer.description')}</p>
    </div>}
    <ul className="space-y-2">{list.data?.map(item => <BalancerRow key={item.id} item={item} canUpdate={canUpdate}
      busy={mutation.isPending} edit={() => edit(item)} remove={() => remove(item)} />)}</ul>
    {open && <BalancerEditor hosts={hosts} item={editing} saving={mutation.isPending} close={close}
      save={body => mutation.mutate({ kind: 'save', id: editing?.id ?? null, body })} />}
    <AlertDialog open={!!removing} onOpenChange={value => { if (!value) remove(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('delete')}</AlertDialogTitle>
          <AlertDialogDescription>{t('hostBalancer.confirmDelete', { name: removing?.name })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={mutation.isPending}
            onClick={() => { if (canUpdate && removing) mutation.mutate({ kind: 'delete', id: removing.id }) }}>
            {t('delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

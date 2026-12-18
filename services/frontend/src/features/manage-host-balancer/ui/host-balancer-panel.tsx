import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  BalancerStrategy, createBalancer, deleteBalancer, getListBalancersQueryKey, listBalancers, updateBalancer,
  type BalancerDetails, type BalancerInput, type BaseHost,
} from '@/shared/api/generated'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Checkbox } from '@/shared/ui/checkbox'
import { balancerDraft, balancerPayload, probesHosts, selectMember, type BalancerDraft } from '../model/balancer-draft'

type Command = { kind: 'save'; id: number | null; body: BalancerInput } | { kind: 'delete'; id: number }
type PanelProps = { hosts: BaseHost[]; canCreate: boolean; canUpdate: boolean }
type EditorProps = { draft: BalancerDraft; change: (patch: Partial<BalancerDraft>) => void }

async function persist(command: Command) {
  if (command.kind === 'delete') return void await deleteBalancer(command.id)
  if (command.id === null) await createBalancer(command.body)
  else await updateBalancer(command.id, command.body)
}

function StrategyFields({ draft, change }: EditorProps) {
  const { t } = useTranslation()
  const hint = draft.strategy === 'leastPing' ? 'pingHint' : draft.strategy === 'leastLoad' ? 'loadHint' : 'simpleHint'
  return <div className="space-y-2">
    <label className="grid gap-1 text-sm">{t('hostBalancer.strategy')}
      <select className="bg-background h-10 rounded-md border px-3" value={draft.strategy}
        onChange={event => change({ strategy: event.target.value as BalancerStrategy })}>
        {Object.values(BalancerStrategy).map(value => <option key={value} value={value}>{t('hostBalancer.' + value)}</option>)}
      </select>
    </label>
    <p className="text-muted-foreground text-xs">{t('hostBalancer.' + hint)}</p>
    {probesHosts(draft.strategy) && <label className="grid gap-1 text-sm">{t('hostBalancer.interval')}
      <Input type="number" min={30} max={3600} required value={draft.probe_interval || ''}
        onChange={event => change({ probe_interval: Number(event.target.value) })} />
    </label>}
  </div>
}

function MemberFields({ hosts, draft, change }: EditorProps & { hosts: BaseHost[] }) {
  const { t } = useTranslation()
  return <fieldset className="space-y-2"><legend className="text-sm font-medium">{t('hostBalancer.members')}</legend>
    <div className="grid max-h-52 gap-2 overflow-y-auto sm:grid-cols-2">
      {hosts.map(host => host.id == null ? null : <label key={host.id} className="flex items-center gap-2 rounded-md border p-2 text-sm">
        <Checkbox checked={draft.host_ids.includes(host.id)} disabled={!draft.host_ids.includes(host.id) && draft.host_ids.length >= 32}
          onCheckedChange={checked => change({ host_ids: selectMember(draft.host_ids, host.id!, checked === true) })} />
        {host.remark || '#' + host.id}{host.is_disabled && ' (' + t('disabled') + ')'}
      </label>)}
    </div>
  </fieldset>
}

function DraftEditor({ hosts, draft, change, editing, reset, busy, save }: EditorProps & {
  hosts: BaseHost[]; editing: boolean; reset: () => void; busy: boolean; save: () => void
}) {
  const { t } = useTranslation()
  return <form className="space-y-3 rounded-md border p-4" onSubmit={event => { event.preventDefault(); save() }}>
    <h2 className="font-medium">{t(editing ? 'hostBalancer.editGroup' : 'hostBalancer.newGroup')}</h2>
    <fieldset disabled={busy} className="space-y-3">
      <label className="grid gap-1 text-sm">{t('hostBalancer.name')}
        <Input required maxLength={120} value={draft.name} onChange={event => change({ name: event.target.value })} />
      </label>
      <StrategyFields {...{ draft, change }} /><MemberFields {...{ hosts, draft, change }} />
      <label className="flex items-center gap-2 text-sm"><Checkbox checked={draft.hide_members}
        onCheckedChange={value => change({ hide_members: value === true })} />{t('hostBalancer.hide')}</label>
      <label className="flex items-center gap-2 text-sm"><Checkbox checked={draft.is_disabled}
        onCheckedChange={value => change({ is_disabled: value === true })} />{t('hostBalancer.disable')}</label>
      <div className="flex gap-2">
        <Button type="submit" disabled={!balancerPayload(draft)}>{t(editing ? 'save' : 'hostBalancer.create')}</Button>
        {editing && <Button type="button" variant="outline" onClick={reset}>{t('cancel')}</Button>}
      </div>
    </fieldset>
  </form>
}

function BalancerRow({ item, canUpdate, busy, edit, remove }: {
  item: BalancerDetails; canUpdate: boolean; busy: boolean; edit: () => void; remove: () => void
}) {
  const { t } = useTranslation()
  return <li className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
    <div><p className="font-medium">{item.name}{item.is_disabled && ' (' + t('disabled') + ')'}</p>
      <p className="text-muted-foreground text-xs">{[
        t('hostBalancer.count', { count: item.host_ids.length }), t('hostBalancer.' + (item.strategy ?? 'roundRobin')),
        item.hide_members && t('hostBalancer.hidden'),
      ].filter(Boolean).join(' · ')}</p>
    </div>
    {canUpdate && <div className="flex gap-2">
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={edit}>{t('edit')}</Button>
      <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={remove}>{t('delete')}</Button>
    </div>}
  </li>
}

function useBalancerCommands() {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const [id, setId] = useState<number | null>(null)
  const [draft, setDraft] = useState(() => balancerDraft())
  const select = (item?: BalancerDetails) => { setId(item?.id ?? null); setDraft(balancerDraft(item)) }
  const mutation = useMutation({
    mutationFn: persist, retry: false,
    onSuccess: async (_, command) => {
      if (command.kind === 'save' || command.id === id) select()
      toast.success(t('operationSuccess'))
      await cache.invalidateQueries({ queryKey: getListBalancersQueryKey() })
    },
    onError: () => toast.error(t('hostBalancer.requestFailed')),
  })
  const change = (patch: Partial<BalancerDraft>) => setDraft(value => ({ ...value, ...patch }))
  return { id, draft, select, change, mutation }
}

export default function HostBalancerPanel({ hosts, canCreate, canUpdate }: PanelProps) {
  const { t } = useTranslation()
  const list = useQuery({ queryKey: getListBalancersQueryKey(), queryFn: ({ signal }) => listBalancers({ signal }), retry: false })
  const { id, draft, select, change, mutation } = useBalancerCommands()
  const canWrite = id === null ? canCreate : canUpdate
  const save = () => {
    const body = balancerPayload(draft)
    if (canWrite && !mutation.isPending && body) mutation.mutate({ kind: 'save', id, body })
  }
  const remove = (item: BalancerDetails) => {
    if (canUpdate && !mutation.isPending && window.confirm(t('hostBalancer.confirmDelete', { name: item.name })))
      mutation.mutate({ kind: 'delete', id: item.id })
  }
  if (list.isPending) return <p role="status">{t('loading')}</p>
  if (list.isError) return <div role="alert" className="space-y-2"><p>{t('hostBalancer.requestFailed')}</p>
    <Button type="button" size="sm" variant="outline" disabled={list.isFetching} onClick={() => void list.refetch()}>
      {t('subscriptionOperator.refresh')}
    </Button></div>
  return <div className="space-y-4">
    {!list.data.length && <p className="text-muted-foreground text-sm">{t('hostBalancer.empty')}</p>}
    <ul className="space-y-2">{list.data.map(item => <BalancerRow key={item.id} item={item} canUpdate={canUpdate}
      busy={mutation.isPending} edit={() => select(item)} remove={() => remove(item)} />)}</ul>
    {canWrite && <DraftEditor hosts={hosts} draft={draft} change={change} busy={mutation.isPending}
      editing={id !== null} save={save} reset={() => select()} />}
  </div>
}
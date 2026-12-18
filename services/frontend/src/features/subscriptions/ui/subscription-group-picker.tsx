import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { canReadResourcePage, hasPermission, useAdmin } from '@/entities/administrator'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { getSubscriptionGroups, PRODUCT_SUBSCRIPTION_GROUPS } from '../api/product-subscriptions'
import { subscriptionErrorStatus } from '../model/subscription-edit'

type PickerProps = { selected: number[]; onSelect: (ids: number[]) => void; initial?: Readonly<Record<number, string>> }
const limit = 20

function useGroupOptions() {
  const { search, debouncedSearch, setSearch } = useDebouncedSearch()
  const [offset, setOffset] = useState(0)
  const result = useQuery({
    queryKey: [...PRODUCT_SUBSCRIPTION_GROUPS, debouncedSearch ?? '', offset],
    queryFn: ({ signal }) => getSubscriptionGroups(debouncedSearch ?? '', limit, offset, signal),
    retry: false,
  })
  const changeSearch = (term: string) => { setOffset(0); setSearch(term) }
  return { search, changeSearch, offset, setOffset, result }
}

type Options = ReturnType<typeof useGroupOptions>

function GroupPickerHeader({ model }: { model: Options }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const canCreate = hasPermission(admin, 'groups', 'create') && canReadResourcePage(admin, 'groups')
  return <div className="flex flex-wrap items-end gap-2">
    <label className="min-w-36 flex-1 text-sm">
      {t('subscriptionOperator.groupSearch')}
      <Input value={model.search} maxLength={128} type="search" onChange={event => model.changeSearch(event.target.value)} />
    </label>
    <Button type="button" size="sm" variant="outline" onClick={() => void model.result.refetch()} disabled={model.result.isFetching}>
      {t('subscriptionOperator.refresh')}
    </Button>
    {canCreate && <Button asChild size="sm" variant="outline">
      <Link to="/subscriptions/groups?create=1" target="_blank" rel="noopener">{t('subscriptionOperator.groupAddLink')}</Link>
    </Button>}
  </div>
}

function GroupOptionsPagination({ model }: { model: Options }) {
  const { t } = useTranslation()
  const total = model.result.data?.total ?? 0
  if (total <= limit && model.offset === 0) return null
  const first = total > model.offset ? model.offset + 1 : 0
  return <div className="flex items-center justify-between gap-2 text-sm">
    <Button type="button" size="sm" variant="outline" disabled={!model.offset || model.result.isFetching}
      onClick={() => model.setOffset(Math.max(0, model.offset - limit))}>{t('previous')}</Button>
    <span aria-live="polite">{first}–{Math.min(model.offset + limit, total)} / {total}</span>
    <Button type="button" size="sm" variant="outline" disabled={model.offset + limit >= total || model.result.isFetching}
      onClick={() => model.setOffset(model.offset + limit)}>{t('next')}</Button>
  </div>
}

function SelectedGroups({ selected, onSelect, names }: PickerProps & { names: Readonly<Record<number, string>> }) {
  const { t } = useTranslation()
  if (!selected.length) return null
  return <div className="space-y-1">
    <ul className="flex flex-wrap gap-2">{selected.map(id => <li key={id}
      className="flex items-center gap-1 rounded border px-2 py-1 text-sm">
      {names[id] || t('subscriptionOperator.unavailableGroup', { id })}
      <Button type="button" variant="ghost" size="sm" aria-label={t('remove') + ': ' + (names[id] || id)}
        onClick={() => onSelect(selected.filter(value => value !== id))}>×</Button>
    </li>)}</ul>
    {selected.some(id => !names[id]) && <p className="text-muted-foreground text-xs">{t('subscriptionOperator.groupsPreserved')}</p>}
  </div>
}

function GroupChoices({ model, selected, onSelect, remember }: PickerProps & {
  model: Options; remember: (id: number, name: string) => void
}) {
  const { t } = useTranslation()
  const { result } = model
  if (result.isPending) return <p role="status" className="text-sm">{t('loading')}</p>
  if (result.isError) return <p role="alert" className="text-destructive text-sm">{
    t(subscriptionErrorStatus(result.error) === 403 ? 'subscriptionOperator.groupsDenied' : 'subscriptionOperator.groupsFailed')
  }</p>
  if (!result.data.groups.length) return <p className="text-muted-foreground text-sm">{t('subscriptionOperator.groupEmpty')}</p>
  return <ul className="max-h-36 overflow-auto rounded border">{result.data.groups.map(group => <li key={group.id}>
    <label className="flex min-h-9 items-center gap-2 px-2 py-1 text-sm">
      <Checkbox checked={selected.includes(group.id)} onCheckedChange={checked => {
        remember(group.id, group.name)
        onSelect(checked === true ? [...selected, group.id] : selected.filter(value => value !== group.id))
      }} />{group.name}
    </label>
  </li>)}</ul>
}

export function SubscriptionGroupPicker({ selected, onSelect, initial }: PickerProps) {
  const { t } = useTranslation()
  const model = useGroupOptions()
  const [seen, setSeen] = useState<Record<number, string>>({})
  const names = { ...initial, ...seen, ...Object.fromEntries((model.result.data?.groups ?? []).map(group => [group.id, group.name])) }
  return <fieldset className="space-y-2">
    <legend className="font-medium text-sm">{t('subscriptionOperator.groupAssignments')}</legend>
    <GroupPickerHeader model={model} />
    <GroupChoices {...{ model, selected, onSelect }} remember={(id, name) => setSeen(old => ({ ...old, [id]: name }))} />
    <GroupOptionsPagination model={model} />
    <SelectedGroups {...{ selected, onSelect, names }} />
  </fieldset>
}

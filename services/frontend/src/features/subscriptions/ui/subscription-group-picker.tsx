import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { canReadResourcePage, useAdmin } from '@/entities/administrator'
import { Button } from '@/shared/ui/button'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { getSubscriptionGroups, PRODUCT_SUBSCRIPTION_GROUPS } from '../api/product-subscriptions'
import { catalogGroupLimit } from '../model/catalog-filters'
import { subscriptionErrorStatus } from '../model/subscription-edit'

type PickerProps = { selected: number[]; onSelect: (ids: number[]) => void; initial?: Readonly<Record<number, string>>; catalog?: boolean }
const limit = 20

function useGroupOptions(catalog: boolean) {
  const { search, debouncedSearch, setSearch } = useDebouncedSearch()
  const [offset, setOffset] = useState(0)
  const result = useQuery({
    queryKey: [...PRODUCT_SUBSCRIPTION_GROUPS, catalog, debouncedSearch ?? '', offset],
    queryFn: ({ signal }) => getSubscriptionGroups(debouncedSearch ?? '', limit, offset, signal, catalog),
    retry: false,
  })
  const changeSearch = (term: string) => { setOffset(0); setSearch(term) }
  return { search, changeSearch, offset, setOffset, result }
}

type Options = ReturnType<typeof useGroupOptions>

function GroupPickerHeader({ model, catalog }: { model: Options; catalog: boolean }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const canManage = canReadResourcePage(admin, 'groups')
  return <div className="flex flex-wrap items-end gap-2">
    <label className="min-w-36 flex-1 text-sm">
      {t('subscriptionOperator.groupSearch')}
      <Input value={model.search} maxLength={128} type="search" onChange={event => model.changeSearch(event.target.value)} />
    </label>
    <Button type="button" size="sm" variant="outline" onClick={() => void model.result.refetch()} disabled={model.result.isFetching}>
      {t('subscriptionOperator.refresh')}
    </Button>
    {canManage && !catalog && <Button asChild size="sm" variant="outline">
      <Link to="/subscriptions/groups" target="_blank" rel="noopener">{t('subscriptionOperator.groupAddLink')}</Link>
    </Button>}
  </div>
}

function SelectedGroups({ selected, onSelect, names, catalog }: PickerProps & { names: Readonly<Record<number, string>> }) {
  const { t } = useTranslation()
  if (!selected.length) return null
  return <div className="space-y-1">
    <ul className="flex flex-wrap gap-2">{selected.map(id => <li key={id}
      className="flex items-center gap-1 rounded border px-2 py-1 text-sm">
      {names[id] || t('subscriptionOperator.unavailableGroup', { id })}
      <Button type="button" variant="ghost" size="sm" aria-label={t('remove') + ': ' + (names[id] || id)}
        onClick={() => onSelect(selected.filter(value => value !== id))}>×</Button>
    </li>)}</ul>
    {!catalog && selected.some(id => !names[id]) && <p className="text-muted-foreground text-xs">{t('subscriptionOperator.groupsPreserved')}</p>}
  </div>
}

function GroupChoices({ model, selected, onSelect, remember, catalog }: PickerProps & {
  model: Options; remember: (id: number, name: string) => void
}) {
  const { t } = useTranslation()
  const { result } = model
  const groupId = useId()
  if (result.isPending) return <p role="status" className="text-sm">{t('loading')}</p>
  if (result.isError) return <p role="alert" className="text-destructive text-sm">{
    t(subscriptionErrorStatus(result.error) === 403 ? 'subscriptionOperator.groupsDenied' : 'subscriptionOperator.groupsFailed')
  }</p>
  if (!result.data.groups.length) return <p className="text-muted-foreground text-sm">{t('subscriptionOperator.groupEmpty')}</p>
  return <ul className="max-h-36 overflow-auto rounded border">{result.data.groups.map(group => <li key={group.id}
    className="flex min-h-9 items-center gap-2 px-2 py-1 text-sm">
      <Checkbox id={groupId + '-' + group.id} aria-label={group.name} disabled={catalog && selected.length >= catalogGroupLimit && !selected.includes(group.id)} checked={selected.includes(group.id)} onCheckedChange={checked => {
        remember(group.id, group.name)
        onSelect(checked === true ? [...selected, group.id] : selected.filter(value => value !== group.id))
      }} />
      <label htmlFor={groupId + '-' + group.id}>{group.name}</label>
  </li>)}</ul>
}

export function SubscriptionGroupPicker({ selected, onSelect, initial, catalog = false }: PickerProps) {
  const { t } = useTranslation()
  const model = useGroupOptions(catalog)
  const [seen, setSeen] = useState<Record<number, string>>({})
  const names = { ...initial, ...seen, ...Object.fromEntries((model.result.data?.groups ?? []).map(group => [group.id, group.name])) }
  return <fieldset className="space-y-2">
    <legend className="font-medium text-sm">{t(catalog ? 'subscriptionBrowse.groups' : 'subscriptionOperator.groupAssignments')}</legend>
    <GroupPickerHeader model={model} catalog={catalog} />
    <GroupChoices {...{ model, selected, onSelect, catalog }} remember={(id, name) => setSeen(old => ({ ...old, [id]: name }))} />
    <BoundedPageNavigation offset={model.offset} limit={limit} total={model.result.data?.total ?? 0}
      onOffset={model.setOffset} busy={model.result.isFetching} />
    <SelectedGroups {...{ selected, onSelect, names, catalog }} />
  </fieldset>
}

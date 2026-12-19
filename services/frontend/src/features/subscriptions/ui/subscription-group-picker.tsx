import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { canReadResourcePage, useAdmin } from '@/entities/administrator'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { getSubscriptionGroups, PRODUCT_SUBSCRIPTION_GROUPS } from '../api/product-subscriptions'
import { catalogGroupLimit } from '../model/catalog-filters'
import { subscriptionErrorStatus } from '../model/subscription-edit'
import { pageSelectionState, updateVisibleSelection } from '../model/visible-selection'

type PickerProps = { selected: number[]; onSelect: (ids: number[]) => void; initial?: Readonly<Record<number, string>>; catalog?: boolean }
const limit = 20

function useGroupOptions(catalog: boolean) {
  const { search, debouncedSearch, setSearch } = useDebouncedSearch()
  const [offset, setOffset] = useState(0)
  const term = debouncedSearch ?? ''
  const result = useQuery({
    queryKey: [...PRODUCT_SUBSCRIPTION_GROUPS, catalog, term, offset],
    queryFn: ({ signal }) => getSubscriptionGroups(term, limit, offset, signal, catalog),
    enabled: search === term,
    retry: false,
  })
  const changeSearch = (term: string) => { setOffset(0); setSearch(term) }
  return { search, changeSearch, offset, setOffset, result, searchPending: search !== term }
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
    <Button type="button" size="sm" variant="outline" onClick={() => void model.result.refetch()} disabled={model.searchPending || model.result.isFetching}>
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
    <ul className="flex flex-wrap gap-2">{selected.map(id => <li key={id} className="min-w-0 max-w-full">
      <Badge variant="outline" className="max-w-full gap-1 pe-1 text-sm font-normal">
        <span className="truncate">{names[id] || t('subscriptionOperator.unavailableGroup', { id })}</span>
        <Button type="button" variant="ghost" size="icon" className="size-6" aria-label={t('remove') + ': ' + (names[id] || id)}
          onClick={() => onSelect(selected.filter(value => value !== id))}><X aria-hidden="true" /></Button>
      </Badge>
    </li>)}</ul>
    {!catalog && selected.some(id => !names[id]) && <p className="text-muted-foreground text-xs">{t('subscriptionOperator.groupsPreserved')}</p>}
  </div>
}

type GroupChoice = { id: number; name: string }
type GroupChoicesProps = PickerProps & { model: Options; remember: (groups: GroupChoice[]) => void }

function SelectGroupPage({ selected, onSelect, remember, groups }: GroupChoicesProps & { groups: GroupChoice[] }) {
  const { t } = useTranslation()
  const visible = groups.map(group => group.id)
  const toggle = (checked: boolean | 'indeterminate') => {
    if (checked === true) remember(groups)
    onSelect(updateVisibleSelection(selected, visible, checked === true))
  }
  return <label className="flex min-h-8 cursor-pointer items-center gap-2 px-2 text-sm">
    <Checkbox checked={pageSelectionState(selected, visible)} onCheckedChange={toggle} />
    <span>{t('subscriptionOperator.selectPage')}</span>
  </label>
}

function GroupChoiceList({ selected, onSelect, remember, catalog, groups }: GroupChoicesProps & { groups: GroupChoice[] }) {
  const groupId = useId()
  const toggle = (group: GroupChoice, checked: boolean) => {
    if (checked) remember([group])
    onSelect(updateVisibleSelection(selected, [group.id], checked))
  }
  return <ul className="max-h-36 overflow-auto rounded border">{groups.map(group => <li key={group.id}
    className="flex min-h-9 items-center gap-2 px-2 py-1 text-sm">
      <Checkbox id={groupId + '-' + group.id} aria-label={group.name} disabled={catalog && selected.length >= catalogGroupLimit && !selected.includes(group.id)}
        checked={selected.includes(group.id)} onCheckedChange={checked => toggle(group, checked === true)} />
      <label htmlFor={groupId + '-' + group.id}>{group.name}</label>
  </li>)}</ul>
}

function GroupChoices(props: GroupChoicesProps) {
  const { t } = useTranslation()
  const { result, searchPending } = props.model
  if (searchPending || result.isPending) return <p role="status" className="text-sm">{t('loading')}</p>
  if (result.isError) return <p role="alert" className="text-destructive text-sm">{
    t(subscriptionErrorStatus(result.error) === 403 ? 'subscriptionOperator.groupsDenied' : 'subscriptionOperator.groupsFailed')
  }</p>
  const groups = result.data.groups
  if (!groups.length) return <p className="text-muted-foreground text-sm">{t('subscriptionOperator.groupEmpty')}</p>
  return <>
    {!props.catalog && <SelectGroupPage {...props} groups={groups} />}
    <GroupChoiceList {...props} groups={groups} />
  </>
}

export function SubscriptionGroupPicker({ selected, onSelect, initial, catalog = false }: PickerProps) {
  const { t } = useTranslation()
  const model = useGroupOptions(catalog)
  const [seen, setSeen] = useState<Record<number, string>>({})
  const names = { ...initial, ...seen, ...Object.fromEntries((model.result.data?.groups ?? []).map(group => [group.id, group.name])) }
  const remember = (groups: GroupChoice[]) => setSeen(old => ({ ...old, ...Object.fromEntries(groups.map(group => [group.id, group.name])) }))
  return <fieldset className="space-y-2">
    <legend className="font-medium text-sm">{t(catalog ? 'subscriptionBrowse.groups' : 'subscriptionOperator.groupAssignments')}</legend>
    <GroupPickerHeader model={model} catalog={catalog} />
    <GroupChoices {...{ model, selected, onSelect, catalog, remember }} />
    <BoundedPageNavigation offset={model.offset} limit={limit} total={model.result.data?.total ?? 0}
      onOffset={model.setOffset} busy={model.searchPending || model.result.isFetching} />
    <SelectedGroups {...{ selected, onSelect, names, catalog }} />
  </fieldset>
}

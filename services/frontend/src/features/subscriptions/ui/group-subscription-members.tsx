import { useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { GROUP_MEMBERSHIPS, getGroupMemberships } from '../api/group-memberships'
import { GroupMembershipReview } from './group-membership-review'

type Props = { group: { id: number; name: string; is_disabled?: boolean }; canEdit: boolean }
const limit = 20

function useGroupMemberPage(groupId: number) {
  const [assigned, setAssigned] = useState(true)
  const [offset, setOffset] = useState(0)
  const { search, debouncedSearch, setSearch } = useDebouncedSearch()
  const term = debouncedSearch?.trim() || ''
  const valid = /^[a-f\d-]*$/i.test(term)
  const list = useQuery({
    queryKey: [...GROUP_MEMBERSHIPS, groupId, assigned, term, offset],
    queryFn: ({ signal }) => getGroupMemberships(groupId, { assigned, search: term, limit, offset }, signal),
    enabled: valid, retry: false,
  })
  const mode = (value: boolean) => { setOffset(0); setAssigned(value) }
  const filter = (value: string) => { setOffset(0); setSearch(value) }
  return { assigned, offset, setOffset, mode, search, filter, valid, list }
}

export function GroupSubscriptionMembers({ group, canEdit }: Props) {
  const { t } = useTranslation()
  const hint = useId()
  const searchInput = useRef<HTMLInputElement | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const page = useGroupMemberPage(group.id)
  const [review, setReview] = useState<string | null>(null)
  const restoreFocus = () => (trigger.current?.isConnected ? trigger.current : searchInput.current)?.focus()
  const data = page.valid && page.list.isSuccess ? page.list.data : undefined
  return <section className="grid gap-3 rounded-lg border p-4" aria-label={t('groupCatalog.members')}>
    <div className="flex flex-wrap gap-2">{[true, false].map(value => <Button key={String(value)} type="button"
      variant={page.assigned === value ? 'default' : 'outline'} aria-pressed={page.assigned === value} onClick={() => page.mode(value)}>
      {t(value ? 'groupCatalog.members' : 'groupCatalog.available')}
    </Button>)}</div>
    <label className="grid gap-1 text-sm">{t('groupCatalog.searchSubscriptions')}
      <Input ref={searchInput} type="search" aria-describedby={hint} dir="ltr" maxLength={36} value={page.search} onChange={event => page.filter(event.target.value)} />
    </label>
    <p id={hint} className="text-xs text-muted-foreground">{t('groupCatalog.subscriptionSearchHint')}</p>
    {page.valid && page.list.isPending && <p role="status">{t('loading')}</p>}
    {page.valid && page.list.isError && <p role="alert">{t('subscriptionRequestFailed')}</p>}
    {(!page.valid || data?.uuids.length === 0) && <p role="status">{t('groupCatalog.noSubscriptions')}</p>}
    {data && <><ul className="divide-y">{data.uuids.map(uuid => <li key={uuid} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <Link to={'/subscriptions?subscription=' + encodeURIComponent(uuid)} className="break-all font-mono text-xs underline"><bdi>{uuid}</bdi></Link>
      {canEdit && (page.assigned || !group.is_disabled) && <Button type="button" size="sm" variant="outline" onClick={event => { trigger.current = event.currentTarget; setReview(uuid) }}>
        {t(page.assigned ? 'groupCatalog.detach' : 'groupCatalog.assign')}
      </Button>}
    </li>)}</ul>
    <BoundedPageNavigation limit={limit} offset={page.offset} total={data.total} onOffset={page.setOffset} busy={page.list.isFetching} /></>}
    {canEdit && review && <GroupMembershipReview key={review} uuid={review} assign={!page.assigned} group={group} restoreFocus={restoreFocus} close={() => setReview(null)} />}
  </section>
}

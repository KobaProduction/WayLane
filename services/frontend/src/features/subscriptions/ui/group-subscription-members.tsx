import { useId, useRef, useState, type Ref } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { BoundedPageNavigation } from '@/shared/ui/bounded-page-navigation'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { GROUP_MEMBERSHIPS, getGroupMemberships } from '../api/group-memberships'
import { GroupMembershipReview } from './group-membership-review'

type Props = { group: { id: number; name: string; is_disabled?: boolean }; canEdit: boolean }
type MemberTab = 'assigned' | 'available'
type MemberAction = { uuid: string; assign: boolean }
type ReviewMember = (action: MemberAction, trigger: HTMLButtonElement) => void
const limit = 20

function useGroupMembershipList(groupId: number, assigned: boolean, term: string, offset: number, ready: boolean) {
  return useQuery({
    queryKey: [...GROUP_MEMBERSHIPS, groupId, assigned, term, offset],
    queryFn: ({ signal }) => getGroupMemberships(groupId, { assigned, search: term, limit, offset }, signal),
    enabled: ready, retry: false,
  })
}

function useGroupMemberPage(groupId: number) {
  const [tab, setTab] = useState<MemberTab>('assigned')
  const [offset, setOffset] = useState(0)
  const { search, debouncedSearch, setSearch } = useDebouncedSearch()
  const term = debouncedSearch?.trim() || ''
  const current = search.trim()
  const valid = /^[a-f\d-]*$/i.test(current)
  const settling = current !== term
  const assigned = tab === 'assigned'
  const list = useGroupMembershipList(groupId, assigned, term, offset, valid && !settling)
  const changeTab = (value: string) => {
    if (value !== 'assigned' && value !== 'available') return
    setOffset(0); setTab(value)
  }
  const filter = (value: string) => { setOffset(0); setSearch(value) }
  return { tab, assigned, offset, setOffset, changeTab, search, filter, valid, settling, list }
}

type MemberPage = ReturnType<typeof useGroupMemberPage>

function MemberFilter({ page, input }: { page: MemberPage; input: Ref<HTMLInputElement> }) {
  const { t } = useTranslation()
  const hint = useId()
  return <>
    <label className="grid gap-1 text-sm">{t('groupCatalog.searchSubscriptions')}
      <Input ref={input} type="search" aria-describedby={hint} dir="ltr" maxLength={36} value={page.search}
        onChange={event => page.filter(event.target.value)} />
    </label>
    <p id={hint} className="text-xs text-muted-foreground">{t('groupCatalog.subscriptionSearchHint')}</p>
  </>
}

function MemberRow({ uuid, assign, canChange, review }: MemberAction & { canChange: boolean; review: ReviewMember }) {
  const { t } = useTranslation()
  return <li className="flex flex-wrap items-center justify-between gap-2 py-2">
    <CompactIdentifier value={uuid}>{label => (
        <Link to={'/subscriptions?subscription=' + encodeURIComponent(uuid)} aria-label={uuid} className="text-xs underline">{label}</Link>
      )}</CompactIdentifier>
    {canChange && <Button type="button" size="sm" variant="outline" onClick={event => review({ uuid, assign }, event.currentTarget)}>
      {t(assign ? 'groupCatalog.assign' : 'groupCatalog.detach')}
    </Button>}
  </li>
}

function MemberResults({ page, canChange, review }: { page: MemberPage; canChange: boolean; review: ReviewMember }) {
  const { t } = useTranslation()
  if (!page.valid) return <p role="status">{t('groupCatalog.noSubscriptions')}</p>
  if (page.settling || page.list.isPending) return <p role="status">{t('loading')}</p>
  if (page.list.isError) return <p role="alert" className="text-destructive text-sm">{t('subscriptionRequestFailed')}</p>
  const data = page.list.data
  return <>
    {data.uuids.length ? <ul className="divide-y">{data.uuids.map(uuid => <MemberRow key={uuid}
      uuid={uuid} assign={!page.assigned} canChange={canChange} review={review} />)}</ul>
      : <p role="status">{t('groupCatalog.noSubscriptions')}</p>}
    <BoundedPageNavigation limit={limit} offset={page.offset} total={data.total} onOffset={page.setOffset} busy={page.list.isFetching} />
  </>
}

export function GroupSubscriptionMembers({ group, canEdit }: Props) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const page = useGroupMemberPage(group.id)
  const searchInput = useRef<HTMLInputElement | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const [review, setReview] = useState<MemberAction | null>(null)
  const openReview: ReviewMember = (action, button) => { trigger.current = button; setReview(action) }
  const closeReview = (saved = false) => { if (saved) trigger.current = null; setReview(null) }
  const restoreFocus = () => (trigger.current?.isConnected ? trigger.current : searchInput.current)?.focus({ preventScroll: true })
  const canChange = canEdit && (page.assigned || !group.is_disabled)
  return <section className="rounded-lg border p-4" aria-label={t('groupCatalog.members')}>
    <Tabs value={page.tab} onValueChange={page.changeTab} activationMode="manual" dir={dir}>
      <TabsList aria-label={t('groupCatalog.members')} className="h-auto max-w-full flex-wrap justify-start">
        <TabsTrigger value="assigned">{t('groupCatalog.members')}</TabsTrigger>
        <TabsTrigger value="available">{t('groupCatalog.available')}</TabsTrigger>
      </TabsList>
      {(['assigned', 'available'] as const).map(tab => <TabsContent key={tab} value={tab} className="space-y-3">
        {page.tab === tab && <><MemberFilter page={page} input={searchInput} />
          <MemberResults page={page} canChange={canChange} review={openReview} /></>}
      </TabsContent>)}
    </Tabs>
    {canEdit && review && <GroupMembershipReview key={review.uuid} {...review} group={group} restoreFocus={restoreFocus} close={closeReview} />}
  </section>
}

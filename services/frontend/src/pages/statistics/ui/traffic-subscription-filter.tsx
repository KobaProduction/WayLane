import { useInfiniteQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Check } from 'lucide-react'
import { listSubscriptions, SUBSCRIPTION_QUERY_KEY } from '@/entities/subscription'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { compactIdentifier } from '@/shared/lib/compact-identifier'
import { Button } from '@/shared/ui/button'
import { Command, CommandInput, CommandItem, CommandList } from '@/shared/ui/command'

type Props = { selected: string; back: () => void; choose: (id: string, label: string) => void }
const uuid = /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/

function useOptions(search: string) {
  return useInfiniteQuery({
    queryKey: [...SUBSCRIPTION_QUERY_KEY, 'statistics', search],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: '25', offset: String(pageParam) })
      if (search) query.set('uuid_search', search)
      return listSubscriptions(query.toString(), signal)
    },
    getNextPageParam: page => page.offset + page.items.length < page.total && page.items.length
      ? page.offset + page.items.length : undefined,
    staleTime: 30000,
  })
}

export function TrafficSubscriptionFilter({ selected, back, choose }: Props) {
  const { t } = useTranslation()
  const { search, debouncedSearch, setSearch } = useDebouncedSearch()
  const query = debouncedSearch ?? ''
  const result = useOptions(query)
  const loading = query !== search || result.isLoading
  const items = result.data?.pages.flatMap(page => page.items) ?? []
  const exact = uuid.test(search) && !items.some(item => item.uuid === search)
  return <>
    <Button variant="ghost" size="sm" onClick={back} className="-ms-2"><ArrowLeft className="rtl:rotate-180" />{t('trafficView.filters')}</Button>
    <Command shouldFilter={false} className="h-auto">
      <CommandInput autoFocus aria-label={t('statisticsSections.subscriptionUuid')} placeholder={t('statisticsSections.subscriptionUuid')} value={search} maxLength={36}
        onValueChange={value => {
          const normalized = value.trim().toLowerCase()
          if (!normalized || /^[a-f\d][a-f\d-]*$/.test(normalized)) setSearch(normalized)
        }} />
      <CommandList className="max-h-60">
        <CommandItem value="all" onSelect={() => choose('', '')}>{t('statisticsSections.all')}{!selected && <Check className="ms-auto" />}</CommandItem>
        {loading ? <p className="p-3 text-muted-foreground">{t('loading')}</p> : <>
          {items.map(item => <CommandItem key={item.uuid} value={item.uuid} title={item.uuid} onSelect={() => choose(item.uuid, item.note || item.uuid)}>
            <span className="min-w-0">
              {item.note && <span className="block truncate">{item.note}</span>}
              <span dir="ltr" className="block break-all font-mono text-xs text-muted-foreground">{compactIdentifier(item.uuid)}</span>
            </span>
            {selected === item.uuid && <Check className="ms-auto shrink-0" />}
          </CommandItem>)}
          {exact && <CommandItem title={search} value={search} onSelect={() => choose(search, search)} className="break-all font-mono text-xs">{compactIdentifier(search)}</CommandItem>}
          {result.isError && <p role="alert" className="p-2 text-destructive">{t('trafficView.lookupError')}</p>}
          {!result.isError && !items.length && !exact && <p className="p-2">{t('statisticsSections.noSubscriptions')}</p>}
        </>}
      </CommandList>
      {result.hasNextPage && <Button variant="ghost" size="sm" disabled={result.isFetching} onClick={() => void result.fetchNextPage()}>
        {t('trafficView.more')}
      </Button>}
    </Command>
  </>
}

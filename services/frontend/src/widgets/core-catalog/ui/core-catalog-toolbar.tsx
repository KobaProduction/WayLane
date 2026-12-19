import type { ReactNode } from 'react'
import { RefreshCw, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

type Props = { query: string; setQuery: (value: string) => void; refresh: () => void; refreshing: boolean; children?: ReactNode }

export function CoreCatalogToolbar({ query, setQuery, refresh, refreshing, children }: Props) {
  const { t } = useTranslation()
  return <div className="flex flex-wrap items-center gap-2 md:gap-3">
    <div className="relative min-w-32 flex-1 md:max-w-md">
      <Search className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input aria-label={t('search')} placeholder={t('search')} className="ps-8 pe-9" value={query} onChange={event => setQuery(event.target.value)} />
      {query && <Button type="button" size="icon" variant="ghost" className="absolute end-1 top-1/2 -translate-y-1/2"
        onClick={() => setQuery('')} aria-label={t('clear')}><X aria-hidden="true" /></Button>}
    </div>
    <Button type="button" size="icon-md" variant="outline" aria-label={t('autoRefresh.refreshNow')} disabled={refreshing} onClick={refresh}>
      <RefreshCw className={refreshing ? 'size-4 animate-spin' : 'size-4'} />
    </Button>
    {children}
  </div>
}

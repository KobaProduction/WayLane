import { Filter, RefreshCw, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { NODE_CORES, type validRegistrationFilter } from '@/entities/node'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import ViewToggle, { type ViewMode } from '@/shared/ui/view-toggle'

type Props = {
  mode: ViewMode
  setMode: (next: ViewMode) => void
  filter: ReturnType<typeof validRegistrationFilter>
  showProfiles: boolean
  refresh: () => void
  refreshing: boolean
}

function useFilters() {
  const [params, change] = useSearchParams()
  function update(key: string, value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    change(next, { replace: true })
  }
  function clear() {
    const next = new URLSearchParams(params)
    next.delete('status')
    next.delete('engine')
    change(next, { replace: true })
  }
  return { update, clear, query: params.get('q') ?? '', engine: params.get('engine') ?? '' }
}

export function InventoryFilters({ mode, setMode, filter, showProfiles, refresh, refreshing }: Props) {
  const { t } = useTranslation()
  const { query, engine, update, clear } = useFilters()
  const count = Number(filter !== 'all') + Number(showProfiles && !!engine)
  return <div className="flex items-center gap-2 md:gap-4">
    <div className="relative min-w-0 flex-1 md:w-[calc(100%/3-10px)] md:flex-none">
      <Search className="absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input aria-label={t('search')} placeholder={t('search')} value={query} onChange={event => update('q', event.target.value)} className="ps-8 pe-10" />
      {query && <button className="absolute end-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        aria-label={t('clear')} onClick={() => update('q', '')}><X className="size-4" /></button>}
    </div>
    <div className="flex shrink-0 items-center gap-2">
      <Popover>
        <PopoverTrigger asChild>
          <Button size="icon-md" variant="ghost" className="relative size-9 rounded-lg border" aria-label={t('nodeInventory.filter')}>
            <Filter className="size-4" />
            {count > 0 && <Badge className="absolute -end-1 -top-1 flex size-4 items-center justify-center rounded-full p-0 text-[10px]">{count}</Badge>}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-60 space-y-3">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('nodeInventory.filter')}</legend>
            {['approved', 'pending', 'revoked'].map(value => <label key={value} className="flex items-center gap-2 text-sm">
              <input type="radio" name="status" checked={filter === value} onChange={() => update('status', value)} />{t('serverInfo.' + value)}
            </label>)}
          </fieldset>
          {showProfiles && <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('nodes.workspace.core')}</legend>
            {NODE_CORES.map(core => <label key={core.id} className="flex items-center gap-2 text-sm">
              <input type="radio" name="engine" checked={engine === core.id} onChange={() => update('engine', core.id)} />{core.name}
            </label>)}
          </fieldset>}
          <Button variant="outline" size="sm" onClick={clear}>{t('clearAllFilters')}</Button>
        </PopoverContent>
      </Popover>
      <Button size="icon-md" variant="ghost" onClick={refresh} className="size-9 rounded-lg border" disabled={refreshing}
        aria-label={t('autoRefresh.refreshNow')} title={t('autoRefresh.refreshNow')}>
        <RefreshCw className={refreshing ? 'size-4 animate-spin' : 'size-4'} />
      </Button>
      <ViewToggle value={mode} onChange={setMode} />
    </div>
  </div>
}

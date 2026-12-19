import { Plus, RefreshCw, Search, X } from 'lucide-react'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import useDirDetection from '../lib/use-dir-detection'
import { cn } from '../lib/utils'
import { Button } from './button'
import { Input } from './input'
import ViewToggle, { type ViewMode } from './view-toggle'

interface SearchControls {
  searchQuery: string
  setSearchQuery: (query: string) => void
  isFetching: boolean
  viewMode: ViewMode
  setViewMode: (view: ViewMode) => void
}

interface SearchViewToolbarProps {
  controls: SearchControls
  onRefresh: () => void
  topPadding?: boolean
  action?: { label: string; onClick: () => void }
}

export function SearchViewToolbar({ controls, onRefresh, topPadding, action }: SearchViewToolbarProps) {
  const { searchQuery, setSearchQuery, isFetching, viewMode, setViewMode } = controls
  const { t } = useTranslation()
  const dir = useDirDetection()
  const refreshLabel = t('autoRefresh.refreshNow')
  const search = useRef<HTMLInputElement>(null)
  const clearSearch = () => {
    setSearchQuery('')
    search.current?.focus()
  }
  return (
    <div dir={dir} className={cn('flex items-center gap-2', topPadding && 'pt-4', 'md:gap-4')}>
      <div className="relative min-w-0 flex-1 md:w-[calc(100%/3-10px)] md:flex-none">
        <Search aria-hidden="true" className="text-muted-foreground pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2" />
        <Input ref={search} dir={dir} aria-label={t('search')} placeholder={t('search')} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className="ps-8 pe-10" />
        {searchQuery && (
          <Button type="button" variant="ghost" size="icon" aria-label={t('listControls.clearSearch')}
            onClick={clearSearch} className="text-muted-foreground absolute end-1 top-1/2 -translate-y-1/2">
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      <div className="flex flex-shrink-0 items-center gap-2">
        <Button
          type="button"
          size="icon-md"
          variant="ghost"
          onClick={() => onRefresh()}
          className={cn('h-9 w-9 rounded-lg border', isFetching && 'opacity-70')}
          aria-label={refreshLabel}
          title={refreshLabel}
        >
          <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
        </Button>
        <ViewToggle value={viewMode} onChange={setViewMode} />
        {action && <ToolbarAction {...action} />}
      </div>
    </div>
  )
}

function ToolbarAction({ label, onClick }: NonNullable<SearchViewToolbarProps['action']>) {
  return (
    <Button type="button" onClick={onClick} aria-label={label} title={label} className="h-9 shrink-0 px-2.5 sm:px-3">
      <Plus className="size-4" aria-hidden="true" />
      <span className="hidden sm:inline">{label}</span>
    </Button>
  )
}

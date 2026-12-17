import { RefreshCw, Search, X } from 'lucide-react'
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
}

export function SearchViewToolbar({ controls, onRefresh, topPadding }: SearchViewToolbarProps) {
  const { searchQuery, setSearchQuery, isFetching, viewMode, setViewMode } = controls
  const { t } = useTranslation()
  const dir = useDirDetection()
  const refreshLabel = t('autoRefresh.refreshNow')
  return (
    <div dir={dir} className={cn('flex items-center gap-2', topPadding && 'pt-4', 'md:gap-4')}>
      <div className="relative min-w-0 flex-1 md:w-[calc(100%/3-10px)] md:flex-none">
        <Search className={cn('absolute', dir === 'rtl' ? 'right-2' : 'left-2', 'text-muted-foreground top-1/2 h-4 w-4 -translate-y-1/2')} />
        <Input placeholder={t('search')} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className={cn('pr-10 pl-8', dir === 'rtl' && 'pr-8 pl-10')} />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className={cn('absolute', dir === 'rtl' ? 'left-2' : 'right-2', 'text-muted-foreground hover:text-foreground top-1/2 -translate-y-1/2')}
          >
            <X className="h-4 w-4" />
          </button>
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
      </div>
    </div>
  )
}

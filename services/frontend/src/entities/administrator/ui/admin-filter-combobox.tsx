import { Avatar, AvatarFallback } from '@/shared/ui/avatar'
import { Button } from '@/shared/ui/button'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/shared/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useDebouncedSearch } from '@/shared/lib/use-debounced-search'
import { cn } from '@/shared/lib/utils'
import { type AdminSimple, type AdminsSimpleResponse, useGetAdminsSimple } from '@/shared/api/generated'
import { Check, ChevronDown, Loader2, Sigma, UserRound } from 'lucide-react'
import { type UIEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface AdminFilterComboboxProps {
  value: string
  onValueChange?: (username: string) => void
  onAdminSelect?: (admin: AdminSimple | null) => void
  className?: string
}

type ChooseAdmin = (admin: AdminSimple | null) => void

const PAGE_SIZE = 20
const ALL_ADMINS = 'all'
const CHOICE_CLASS = 'flex min-w-0 items-center gap-2 px-2 py-1.5 text-xs sm:text-sm'
const TRIGGER_BUTTON_CLASS = 'hover:bg-muted/50 h-8 w-full min-w-0 justify-between px-2 text-xs font-medium transition-colors sm:px-3 sm:text-sm'
const TRIGGER_LABEL_CLASS = 'flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2'

function rowDirection(dir: string) {
  return dir === 'rtl' ? 'flex-row-reverse' : 'flex-row'
}

function mergeAdminPage(current: AdminSimple[], page: AdminSimple[]) {
  const next = new Map(current.map(admin => [admin.username, admin]))
  for (const admin of page) {
    if (admin.username !== 'system') next.set(admin.username, admin)
  }
  return [...next.values()]
}

function usePageRequest() {
  const requestedOffset = useRef(0)
  const [offset, setOffset] = useState(0)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const reset = useCallback(() => {
    requestedOffset.current = 0
    setOffset(0)
    setIsLoadingMore(false)
  }, [])
  const requestMore = useCallback(() => {
    requestedOffset.current += PAGE_SIZE
    setIsLoadingMore(true)
    setOffset(requestedOffset.current)
  }, [])
  return { offset, isLoadingMore, setIsLoadingMore, reset, requestMore }
}

function useAdminPageState(search: string | undefined) {
  const { offset, isLoadingMore, setIsLoadingMore, reset, requestMore } = usePageRequest()
  const [admins, setAdmins] = useState<AdminSimple[]>([])
  const [hasMore, setHasMore] = useState(true)
  useEffect(() => {
    reset()
    setAdmins([])
    setHasMore(true)
  }, [search, reset])
  const receivePage = useCallback((response: AdminsSimpleResponse) => {
    const page = response.admins || []
    setAdmins(current => mergeAdminPage(offset === 0 ? [] : current, page))
    setHasMore(page.length > 0 && offset + page.length < response.total)
    setIsLoadingMore(false)
  }, [offset, setIsLoadingMore])
  return { admins, hasMore, offset, isLoadingMore, requestMore, receivePage }
}

function useAdminQuery(search: string | undefined, offset: number, open: boolean) {
  return useGetAdminsSimple(
    { limit: PAGE_SIZE, offset, sort: 'username', ...(search ? { search } : {}) },
    { query: { enabled: open } },
  )
}

interface AdminScrollState {
  hasMore: boolean
  isFetching: boolean
  isLoadingMore: boolean
  requestMore: () => void
}

function useAdminInfiniteScroll({ hasMore, isFetching, isLoadingMore, requestMore }: AdminScrollState) {
  return useCallback((event: UIEvent<HTMLDivElement>) => {
    if (isLoadingMore || isFetching || !hasMore) return
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
    if (scrollHeight - scrollTop - clientHeight < 90) requestMore()
  }, [hasMore, isFetching, isLoadingMore, requestMore])
}

function useAdminOptions(open: boolean) {
  const { debouncedSearch, setSearch } = useDebouncedSearch('', 300)
  const { admins, hasMore, offset, isLoadingMore, requestMore, receivePage } = useAdminPageState(debouncedSearch)
  const { data, isLoading, isFetching } = useAdminQuery(debouncedSearch, offset, open)
  useEffect(() => {
    if (data) receivePage(data)
  }, [data, receivePage])
  const handleScroll = useAdminInfiniteScroll({ hasMore, isFetching, isLoadingMore, requestMore })
  const initialLoading = open && admins.length === 0 && isFetching
  const paging = isLoadingMore || (!initialLoading && (isLoading || isFetching))
  return { admins, handleScroll, initialLoading, paging, setSearch }
}

interface AdminAvatarProps {
  label: string
  all?: boolean
  highlight?: boolean
}

function AdminFilterAvatar({ label, all = false, highlight = false }: AdminAvatarProps) {
  return (
    <Avatar className="h-4 w-4 flex-shrink-0 sm:h-5 sm:w-5">
      <AvatarFallback className={cn(highlight ? 'bg-primary/10' : 'bg-muted', 'text-xs font-medium')}>
        {all ? <Sigma className="h-3 w-3" /> : label.charAt(0).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  )
}

interface AdminChoiceProps {
  admin: AdminSimple
  selected: boolean
  dir: string
  choose: ChooseAdmin
}

function AdminFilterChoice({ admin, selected, dir, choose }: AdminChoiceProps) {
  return (
    <CommandItem
      value={admin.username}
      onSelect={() => choose(admin)}
      className={cn(CHOICE_CLASS, rowDirection(dir))}
    >
      <AdminFilterAvatar label={admin.username} />
      <span className="flex-1 truncate">{admin.username}</span>
      <div className="flex flex-shrink-0 items-center gap-1">
        <UserRound className="text-primary h-3 w-3" />
        {selected && <Check className="text-primary h-3 w-3" />}
      </div>
    </CommandItem>
  )
}

function AllAdminsChoice({ selected, dir, choose }: Omit<AdminChoiceProps, 'admin'>) {
  const { t } = useTranslation()
  const label = t('statistics.adminFilterAll')
  return (
    <CommandItem value={ALL_ADMINS} onSelect={() => choose(null)} className={cn(CHOICE_CLASS, rowDirection(dir))}>
      <AdminFilterAvatar label={label} all highlight />
      <span className="flex-1 truncate">{label}</span>
      {selected && <Check className="text-primary h-3 w-3" />}
    </CommandItem>
  )
}

function EmptyAdminChoices({ loading }: { loading: boolean }) {
  const { t } = useTranslation()
  return (
    <CommandEmpty>
      {loading ? (
        <div className="text-muted-foreground flex items-center justify-center gap-2 py-3 text-xs sm:py-4 sm:text-sm">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>{t('loading', { defaultValue: 'Loading...' })}</span>
        </div>
      ) : (
        <div className="text-muted-foreground py-3 text-center text-xs sm:py-4 sm:text-sm">
          {t('noAdminsFound', { defaultValue: 'No admins found' })}
        </div>
      )}
    </CommandEmpty>
  )
}

function AdminPagingIndicator() {
  return (
    <div className="flex justify-center py-2">
      <Loader2 className="text-muted-foreground h-3 w-3 animate-spin" />
    </div>
  )
}

interface AdminFilterMenuProps {
  value: string
  dir: string
  options: ReturnType<typeof useAdminOptions>
  choose: ChooseAdmin
}

function AdminFilterChoices({ value, dir, options, choose }: AdminFilterMenuProps) {
  const { admins, initialLoading, paging, handleScroll } = options
  return (
    <CommandList onScroll={handleScroll}>
      <EmptyAdminChoices loading={initialLoading} />
      <AllAdminsChoice selected={value === ALL_ADMINS} dir={dir} choose={choose} />
      {admins.map(admin => (
        <AdminFilterChoice
          key={admin.username}
          admin={admin}
          selected={value === admin.username}
          dir={dir}
          choose={choose}
        />
      ))}
      {paging && <AdminPagingIndicator />}
    </CommandList>
  )
}

function AdminFilterMenu({ value, dir, options, choose }: AdminFilterMenuProps) {
  const { t } = useTranslation()
  return (
    <PopoverContent className="w-[min(92vw,20rem)] p-1 sm:w-[20rem]" sideOffset={4} align={dir === 'rtl' ? 'end' : 'start'}>
      <Command>
        <CommandInput
          placeholder={t('search', { defaultValue: 'Search' })}
          onValueChange={options.setSearch}
          className="h-8 text-sm"
        />
        <AdminFilterChoices value={value} dir={dir} options={options} choose={choose} />
      </Command>
    </PopoverContent>
  )
}

interface AdminTriggerLabelProps {
  label: string
  dir: string
  all: boolean
  showAdminIcon: boolean
}

function AdminTriggerLabel({ label, dir, all, showAdminIcon }: AdminTriggerLabelProps) {
  return (
    <div className={cn(TRIGGER_LABEL_CLASS, rowDirection(dir))}>
      <AdminFilterAvatar label={label} all={all} />
      <span className="truncate">{label}</span>
      {showAdminIcon && (
        <div className="flex-shrink-0">
          <UserRound className="text-primary h-3 w-3" />
        </div>
      )}
    </div>
  )
}

function AdminFilterTrigger({ value, dir, admins }: { value: string; dir: string; admins: AdminSimple[] }) {
  const { t } = useTranslation()
  const selectedAdmin = useMemo(() => admins.find(admin => admin.username === value), [admins, value])
  const all = value === ALL_ADMINS
  const label = all ? t('statistics.adminFilterAll') : selectedAdmin?.username || value
  return (
    <PopoverTrigger asChild>
      <Button variant="outline" className={TRIGGER_BUTTON_CLASS}>
        <AdminTriggerLabel label={label} dir={dir} all={all} showAdminIcon={!all && Boolean(selectedAdmin)} />
        <ChevronDown className="text-muted-foreground ml-1 h-3 w-3 flex-shrink-0" />
      </Button>
    </PopoverTrigger>
  )
}

export default function AdminFilterCombobox({ value, onValueChange, onAdminSelect, className }: AdminFilterComboboxProps) {
  const dir = useDirDetection()
  const [open, setOpen] = useState(false)
  const options = useAdminOptions(open)
  const choose: ChooseAdmin = admin => {
    onValueChange?.(admin?.username ?? ALL_ADMINS)
    onAdminSelect?.(admin)
    setOpen(false)
  }
  return (
    <div className={cn('w-full', className)} dir={dir}>
      <Popover open={open} onOpenChange={setOpen}>
        <AdminFilterTrigger value={value} dir={dir} admins={options.admins} />
        <AdminFilterMenu value={value} dir={dir} options={options} choose={choose} />
      </Popover>
    </div>
  )
}

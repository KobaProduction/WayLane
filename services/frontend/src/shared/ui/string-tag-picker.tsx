import { Badge } from './badge'
import { Button } from './button'
import { Input } from './input'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { ScrollArea } from './scroll-area'
import { Separator } from './separator'
import { cn } from '@/shared/lib/utils'
import { Check, ChevronDown, Plus, Search, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

export type StringTagPickerMode = 'single' | 'multi'

export interface StringTagPickerProps {
  mode: StringTagPickerMode
  options: readonly string[]
  disabled?: boolean
  className?: string
  /** single */
  valueSingle?: string
  onChangeSingle?: (next: string) => void
  /** multi */
  valueMulti?: string[]
  onChangeMulti?: (next: string[]) => void
  /** Shown when there are no profile tags (multi) — inside popover / trigger context. */
  emptyHint?: ReactNode
  placeholder?: string
  clearAllLabel?: string
  addButtonLabel?: string
}

function sortUniqueOptions(options: readonly string[]): string[] {
  return [...new Set(options.filter(t => typeof t === 'string' && t.trim() !== ''))].sort((a, b) => a.localeCompare(b))
}

function normalizeQuery(q: string): string {
  return q.trim().toLowerCase()
}

type Translate = ReturnType<typeof useTranslation>['t']

function useTagPopover(options: readonly string[]) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [customDraft, setCustomDraft] = useState('')
  const sorted = useMemo(() => sortUniqueOptions(options), [options])

  const resetPopoverUi = useCallback(() => {
    setQuery('')
    setCustomDraft('')
  }, [])
  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next)
    if (!next) resetPopoverUi()
  }, [resetPopoverUi])

  return { open, setOpen, query, setQuery, customDraft, setCustomDraft, sorted, handleOpenChange }
}

type TagPopover = ReturnType<typeof useTagPopover>
type ViewCommonProps = Pick<StringTagPickerProps, 'disabled' | 'className' | 'placeholder'> & { popover: TagPopover; t: Translate }

function matchesSortedOption(options: string[], value: string): boolean {
  return options.some(option => option.toLowerCase() === value.toLowerCase())
}

type SingleTagViewProps = ViewCommonProps & Pick<StringTagPickerProps, 'onChangeSingle'> & { trimmed: string }

function SingleTagPickerTrigger({ disabled, className, placeholder, trimmed, popover: { open }, t }: SingleTagViewProps) {
  return (
    <PopoverTrigger asChild>
      <Button
        type="button"
        variant="outline"
        role="combobox"
        aria-expanded={open}
        disabled={disabled}
        dir="ltr"
        className={cn('h-10 w-full min-w-0 justify-between gap-2 px-3 font-normal', !trimmed && 'text-muted-foreground', className)}
      >
        <span className={cn('min-w-0 flex-1 truncate text-start text-sm', trimmed && 'text-foreground')}>
          {trimmed || placeholder || t('coreEditor.tagPicker.chooseTag', { defaultValue: 'Choose tag…' })}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
      </Button>
    </PopoverTrigger>
  )
}

function SingleTagPickerList({ disabled, placeholder, trimmed, t, popover, onChangeSingle }: SingleTagViewProps) {
  const { query, sorted, setOpen } = popover
  const q = normalizeQuery(query)
  const filtered = q === '' ? sorted : sorted.filter(tag => tag.toLowerCase().includes(q))
  return (
    <ScrollArea className="h-[min(40dvh,14rem)] min-h-0 overscroll-contain" onWheelCapture={event => event.stopPropagation()} onTouchMoveCapture={event => event.stopPropagation()}>
      <div className="p-1.5" dir="ltr">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            onChangeSingle?.('')
            setOpen(false)
          }}
          className={cn('hover:bg-accent flex w-full items-center gap-2 rounded-sm px-2 py-2 text-start text-xs transition-colors', trimmed === '' && 'bg-accent/60')}
        >
          <span className="text-muted-foreground">{placeholder ?? '—'}</span>
          {trimmed === '' ? <Check className="ms-auto h-3.5 w-3.5 shrink-0" /> : null}
        </button>

        {trimmed !== '' && !sorted.some(t => t === trimmed) ? (
          <div className="text-muted-foreground rounded-sm border border-dashed px-2 py-1.5 text-[11px]">
            {t('coreEditor.tagPicker.customValueActive', {
              defaultValue: 'Using custom tag (not in profile list):',
            })}{' '}
            <span className="text-foreground">{trimmed}</span>
          </div>
        ) : null}

        {filtered.length === 0 && q !== '' ? (
          <p className="text-muted-foreground px-2 py-3 text-center text-xs">{t('coreEditor.tagPicker.noMatches', { defaultValue: 'No matching tags.' })}</p>
        ) : (
          filtered.map(tag => {
            const selected = tag === trimmed
            return (
              <button
                key={tag}
                type="button"
                disabled={disabled}
                onClick={() => {
                  onChangeSingle?.(tag)
                  setOpen(false)
                }}
                className={cn('hover:bg-accent flex w-full items-center gap-2 rounded-sm px-2 py-2 text-start text-sm transition-colors', selected && 'bg-accent/70')}
              >
                <span className="min-w-0 flex-1 truncate">{tag}</span>
                {selected ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
              </button>
            )
          })
        )}
      </div>
    </ScrollArea>
  )
}

function SingleTagPickerDraft({ disabled, trimmed, t, popover, onChangeSingle }: SingleTagViewProps) {
  const { query, sorted, customDraft, setCustomDraft, setOpen } = popover
  const queryTrimmed = query.trim()
  const canAddCustom = queryTrimmed !== '' && !matchesSortedOption(sorted, queryTrimmed) && queryTrimmed !== trimmed
  const applyDraft = () => {
    const value = customDraft.trim()
    if (!value || !onChangeSingle) return
    onChangeSingle(value)
    setOpen(false)
    setCustomDraft('')
  }

  return (
    <div className="space-y-2 p-2">
      <p className="text-muted-foreground text-[11px] font-medium">{t('coreEditor.tagPicker.customTag', { defaultValue: 'Custom tag' })}</p>
      <div className="flex gap-2">
        <Input
          dir="ltr"
          className="h-9 text-sm"
          placeholder={t('coreEditor.tagPicker.customPlaceholder', { defaultValue: 'e.g. proxy-1' })}
          value={customDraft}
          onChange={e => setCustomDraft(e.target.value)}
          disabled={disabled}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault()
              applyDraft()
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          className="h-9 shrink-0"
          disabled={disabled || customDraft.trim() === ''}
          onClick={applyDraft}
        >
          {t('coreEditor.tagPicker.apply', { defaultValue: 'Apply' })}
        </Button>
      </div>
      {canAddCustom ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-8 w-full text-xs"
          disabled={disabled}
          onClick={() => {
            onChangeSingle?.(query.trim())
            setOpen(false)
          }}
        >
          {t('coreEditor.tagPicker.useSearchAsTag', {
            defaultValue: 'Use "{{tag}}" as tag',
            tag: query.trim(),
          })}
        </Button>
      ) : null}
    </div>
  )
}

function SingleTagPicker({ valueSingle, ...props }: ViewCommonProps & Pick<StringTagPickerProps, 'onChangeSingle'> & { valueSingle: string }) {
  const { disabled, t, popover: { query, setQuery } } = props
  const options = { ...props, trimmed: valueSingle.trim() }
  return (
    <>
      <SingleTagPickerTrigger {...options} />
      <PopoverContent
        className="w-[var(--radix-popover-trigger-width)] max-w-[min(96vw,420px)] min-w-[280px] p-0"
        align="start"
        collisionPadding={8}
        onWheel={e => e.stopPropagation()}
        onTouchMove={e => e.stopPropagation()}
      >
        <div className="flex max-h-[min(60dvh,360px)] flex-col">
          <div className="shrink-0 border-b p-2">
            <div className="relative">
              <Search className="text-muted-foreground pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
              <Input
                dir="ltr"
                className="h-9 ps-8 text-sm"
                placeholder={t('coreEditor.tagPicker.searchTags', { defaultValue: 'Search or type a tag…' })}
                value={query}
                onChange={e => setQuery(e.target.value)}
                disabled={disabled}
                autoFocus
              />
            </div>
          </div>
          <SingleTagPickerList {...options} />
          <Separator />
          <SingleTagPickerDraft {...options} />
        </div>
      </PopoverContent>
    </>
  )
}

type MultiTagViewProps = ViewCommonProps & Pick<StringTagPickerProps, 'onChangeMulti' | 'emptyHint' | 'clearAllLabel' | 'addButtonLabel'> & { list: string[] }
type TagChipProps = Pick<MultiTagViewProps, 'disabled' | 't'> & { tag: string; removeTag: (tag: string) => void }

function TagPickerChip({ tag, disabled, removeTag, t }: TagChipProps) {
  return (
    <Badge variant="secondary" className="max-w-full gap-1 py-0.5 pr-1 pl-2 text-[11px] font-normal">
      <span className="truncate">{tag}</span>
      <span
        role="button"
        tabIndex={0}
        className="hover:bg-muted-foreground/20 inline-flex shrink-0 rounded p-0.5"
        onClick={e => {
          e.preventDefault()
          e.stopPropagation()
          if (disabled) return
          removeTag(tag)
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            e.stopPropagation()
            if (disabled) return
            removeTag(tag)
          }
        }}
        aria-label={t('coreEditor.tagPicker.removeTag', { defaultValue: 'Remove {{tag}}', tag })}
      >
        <X className="h-3 w-3" />
      </span>
    </Badge>
  )
}

function MultiTagPickerTrigger({ list, disabled, className, placeholder, popover: { open }, t, onChangeMulti }: MultiTagViewProps) {
  const removeTag = (tag: string) => onChangeMulti?.(list.filter(item => item !== tag))
  return (
    <PopoverTrigger asChild>
      <Button
        type="button"
        variant="outline"
        role="combobox"
        aria-expanded={open}
        disabled={disabled}
        dir="ltr"
        className={cn('h-auto min-h-10 w-full min-w-0 justify-between gap-2 p-2 text-left font-normal', className)}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {list.length === 0 ? (
            <span className="text-muted-foreground text-sm">{placeholder}</span>
          ) : (
            list.map(tag => <TagPickerChip key={tag} {...{ tag, disabled, removeTag, t }} />)
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {list.length > 0 ? <span className="bg-muted text-muted-foreground rounded-md px-1.5 py-0.5 text-[10px] font-medium tabular-nums">{list.length}</span> : null}
          <ChevronDown className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
        </div>
      </Button>
    </PopoverTrigger>
  )
}

function MultiTagPickerList({ list, disabled, t, popover, onChangeMulti }: MultiTagViewProps) {
  const { sorted, query } = popover
  const queryTrim = query.trim()
  const qn = normalizeQuery(query)
  const available = sorted.filter(tag => !list.includes(tag))
  const filteredAvailable = qn === '' ? available : available.filter(tag => tag.toLowerCase().includes(qn))
  return (
    <ScrollArea className="h-[min(42dvh,16rem)] min-h-0 overscroll-contain" onWheelCapture={event => event.stopPropagation()} onTouchMoveCapture={event => event.stopPropagation()}>
      <div className="space-y-0.5 p-2" dir="ltr">
        {filteredAvailable.length === 0 && queryTrim && sorted.length > 0 ? (
          <p className="text-muted-foreground px-1 py-2 text-center text-xs">{t('coreEditor.tagPicker.allMatchingAdded', { defaultValue: 'All matching tags are already selected.' })}</p>
        ) : null}

        {filteredAvailable.map(tag => (
          <button
            key={tag}
            type="button"
            disabled={disabled}
            onClick={() => onChangeMulti?.([...list, tag])}
            className="hover:bg-accent/80 flex w-full items-center gap-2 rounded-md px-2 py-2 text-start transition-colors disabled:pointer-events-none disabled:opacity-50"
          >
            <Plus className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-sm">{tag}</span>
          </button>
        ))}

        {sorted.length === 0 && queryTrim ? (
          <p className="text-muted-foreground px-1 py-2 text-xs">
            {t('coreEditor.tagPicker.noProfileTags', {
              defaultValue: 'No tags from the profile. Add a custom tag below.',
            })}
          </p>
        ) : null}
      </div>
    </ScrollArea>
  )
}

function MultiTagPickerCustom({ list, disabled, t, popover, addButtonLabel, onChangeMulti }: MultiTagViewProps) {
  const { sorted, query, setQuery } = popover
  const queryTrim = query.trim()
  if (!queryTrim || matchesSortedOption(list, queryTrim) || matchesSortedOption(sorted, queryTrim)) return null

  return (
    <div className="border-t px-2 py-2">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="h-8 w-full text-sm"
        disabled={disabled}
        onClick={() => {
          onChangeMulti?.([...list, queryTrim])
          setQuery('')
        }}
      >
        {addButtonLabel ??
          t('coreEditor.tagPicker.addCustomTag', {
            defaultValue: 'Add "{{tag}}"',
            tag: queryTrim,
          })}
      </Button>
    </div>
  )
}

function MultiTagPickerSelected({ list, disabled, t, onChangeMulti, clearAllLabel }: MultiTagViewProps) {
  if (list.length === 0) return null
  return (
    <>
      <Separator />
      <div className="space-y-2 px-2 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground text-xs font-medium">{t('coreEditor.tagPicker.selectedTags', { count: list.length, defaultValue: 'Selected ({{count}})' })}</span>
          <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive h-7 text-xs" disabled={disabled} onClick={() => onChangeMulti?.([])}>
            {clearAllLabel}
          </Button>
        </div>
        <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto overscroll-contain">
          {list.map(tag => (
            <Badge key={tag} variant="outline" className="gap-1 py-0.5 pr-1 pl-2 text-[11px] font-normal">
              <span className="max-w-[200px] truncate">{tag}</span>
              <button
                type="button"
                className="hover:bg-destructive/15 hover:text-destructive rounded p-0.5"
                disabled={disabled}
                onClick={() => onChangeMulti?.(list.filter(x => x !== tag))}
                aria-label={t('coreEditor.tagPicker.removeTag', { defaultValue: 'Remove {{tag}}', tag })}
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      </div>
    </>
  )
}

function MultiTagPicker(props: MultiTagViewProps) {
  const { t, disabled, emptyHint, popover: { query, setQuery, sorted } } = props
  return (
    <>
      <MultiTagPickerTrigger {...props} />
      <PopoverContent className="w-[min(96vw,400px)] p-0" align="start" side="bottom" onWheel={e => e.stopPropagation()} onTouchMove={e => e.stopPropagation()}>
        <div className="flex max-h-[min(72dvh,28rem)] flex-col">
          <div className="border-b p-2">
            <div className="relative">
              <Search className="text-muted-foreground pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
              <Input
                dir="ltr"
                className="h-9 ps-8 text-sm"
                placeholder={t('coreEditor.tagPicker.searchOrAdd', { defaultValue: 'Search tags or type to add…' })}
                value={query}
                onChange={e => setQuery(e.target.value)}
                disabled={disabled}
              />
            </div>
          </div>
          {sorted.length === 0 && !query.trim() ? (
            <div className="text-muted-foreground px-3 py-4 text-xs leading-snug">{emptyHint}</div>
          ) : (
            <>
              <MultiTagPickerList {...props} />
              <MultiTagPickerCustom {...props} />
              <MultiTagPickerSelected {...props} />
            </>
          )}
        </div>
      </PopoverContent>
    </>
  )
}

/** Tag picker: single (search + list + custom) or multi (checkboxes + chips + custom). */
export function StringTagPicker({
  mode,
  options,
  disabled,
  className,
  valueSingle = '',
  onChangeSingle,
  valueMulti = [],
  onChangeMulti,
  emptyHint,
  placeholder,
  clearAllLabel,
  addButtonLabel,
}: StringTagPickerProps) {
  const { t } = useTranslation()
  const popover = useTagPopover(options)
  const common = { disabled, className, placeholder, popover, t }

  return (
    <Popover open={popover.open} onOpenChange={popover.handleOpenChange}>
      {mode === 'single'
        ? <SingleTagPicker {...common} {...{ valueSingle, onChangeSingle }} />
        : <MultiTagPicker {...common} {...{ list: valueMulti ?? [], onChangeMulti, emptyHint, clearAllLabel, addButtonLabel }} />}
    </Popover>
  )
}

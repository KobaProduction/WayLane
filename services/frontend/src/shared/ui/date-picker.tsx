'use client'

import { addDays } from 'date-fns'
import { useState, useEffect, useCallback, ChangeEvent, KeyboardEvent, MouseEvent } from 'react'
import { Calendar as CalendarIcon, X } from 'lucide-react'
import { DateRange } from 'react-day-picker'
import { cn } from '@/shared/lib/utils'
import { Button } from './button'
import { Calendar } from './calendar'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { Input } from './input'
import { useTranslation } from 'react-i18next'
import { Calendar as PersianCalendar } from './persian-calendar'
import { formatDateByLocale, formatDateShort, isDateDisabled, isPersianLocaleLanguage, serializeDatePickerValue } from '@/shared/lib/datePickerUtils'
import { parseDateInput } from '@/shared/lib/dateTimeParsing'
import { useTheme } from '@/shared/lib/theme-provider'
import { DATE_PICKER_PREFERENCE_KEY, getDatePickerPreference, type DatePickerPreference } from '@/shared/lib/dashboardPreferenceStorage'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useIsMobile } from '@/shared/lib/use-mobile'

export type DatePickerMode = 'single' | 'range'

export type DatePickerAlign = 'start' | 'center' | 'end'

export type DatePickerSide = 'top' | 'right' | 'bottom' | 'left'

interface BaseDatePickerProps {
  /**
   * Label for the date picker
   */
  label?: string
  /**
   * Placeholder text
   */
  placeholder?: string
  /**
   * Minimum selectable date
   */
  minDate?: Date
  /**
   * Maximum selectable date
   */
  maxDate?: Date
  /**
   * Default range for range mode (defaults to last 7 days)
   */
  defaultRange?: DateRange
  /**
   * Whether dates after a certain date should be disabled (for range mode, typically today)
   */
  disableAfter?: Date
  /**
   * Number of months to show in calendar
   */
  numberOfMonths?: number
  /**
   * Custom className
   */
  className?: string
  /**
   * Whether the picker is open (controlled)
   */
  open?: boolean
  /**
   * Callback when open state changes
   */
  onOpenChange?: (open: boolean) => void
  /**
   * Custom date formatter function
   */
  formatDate?: (date: Date) => string
  /**
   * Field name for form integration
   */
  fieldName?: string
  /**
   * Callback for field change (for form integration)
   */
  onFieldChange?: (fieldName: string, value: any) => void
  /**
   * Alignment of the popover (overrides responsive defaults when set)
   */
  align?: DatePickerAlign
  /**
   * Side of the popover (overrides responsive defaults when set)
   */
  side?: DatePickerSide
  /**
   * When `align` is unset: alignment on viewports wider than mobile (mobile uses `end`).
   * @default 'end'
   */
  popoverAlignDesktop?: DatePickerAlign
  /**
   * When `side` is unset: side on viewports wider than mobile (mobile uses `bottom`).
   * @default 'bottom'
   */
  popoverSideDesktop?: DatePickerSide
}

export type SingleDatePickerProps = BaseDatePickerProps & {
  /**
   * Mode of the date picker: 'single' for single date selection
   */
  mode: 'single'
  /**
   * Callback when date changes
   */
  onDateChange: (date: Date | undefined) => void
  onRangeChange?: (range: DateRange | undefined) => void
  /**
   * Initial/controlled date value (for single mode)
   */
  date?: Date | null
  range?: never
  /**
   * Initial/controlled range value (for range mode)
   */
  showTime?: boolean
  /**
   * Whether to use UTC timestamp (only for single mode with showTime)
   */
  useUtcTimestamp?: boolean
}

export type RangeDatePickerProps = BaseDatePickerProps & {
  /**
   * Mode of the date picker: 'range' for date range selection
   */
  mode: 'range'
  /**
   * Callback when range changes
   */
  onDateChange?: never
  onRangeChange: (range: DateRange | undefined) => void
  /**
   * Initial/controlled date value (for single mode)
   */
  date?: never
  /**
   * Initial/controlled range value (for range mode)
   */
  range?: DateRange | undefined
  showTime?: never
  useUtcTimestamp?: never
}

export type DatePickerProps = SingleDatePickerProps | RangeDatePickerProps

type PickerTranslate = ReturnType<typeof useTranslation>['t']
type SetDate = (date: Date | undefined) => void
type SetRange = (range: DateRange | undefined) => void

function useDatePickerOpen(controlledOpen?: boolean, onOpenChange?: (open: boolean) => void) {
  const [internalOpen, setInternalOpen] = useState(false)
  const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen
  const setIsOpen = (open: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(open)
    onOpenChange?.(open)
  }
  return { isOpen, setIsOpen }
}

function useInternalDate(date?: Date | null) {
  const [internalDate, setInternalDate] = useState<Date | undefined>(date || undefined)
  useEffect(() => {
    if (date !== undefined) setInternalDate(date || undefined)
  }, [date])
  return [internalDate, setInternalDate] as const
}

function initialRange(mode: DatePickerMode, range?: DateRange, defaultRange?: DateRange): DateRange | undefined {
  return range || defaultRange || (mode === 'range' ? { from: addDays(new Date(), -7), to: new Date() } : undefined)
}

function useInternalRange(mode: DatePickerMode, range?: DateRange, defaultRange?: DateRange, onRangeChange?: SetRange) {
  const [internalRange, setInternalRange] = useState<DateRange | undefined>(initialRange(mode, range, defaultRange))
  useEffect(() => {
    if (range !== undefined) setInternalRange(range)
  }, [range])
  useEffect(() => {
    if (mode === 'range' && internalRange && onRangeChange) onRangeChange(internalRange)
  }, [])
  return [internalRange, setInternalRange] as const
}

function useStoredDatePreference(setDatePreference: (preference: DatePickerPreference) => void) {
  useEffect(() => {
    const storedPreference = getDatePickerPreference()
    setDatePreference(storedPreference)

    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === DATE_PICKER_PREFERENCE_KEY) setDatePreference(getDatePickerPreference())
    }

    window.addEventListener('storage', handleStorageChange)
    return () => window.removeEventListener('storage', handleStorageChange)
  }, [setDatePreference])
}

type DatePickerActions = {
  currentDate?: Date
  minDate?: Date
  useUtcTimestamp: boolean
  setInternalDate: SetDate
  onDateChange: SetDate
  onFieldChange?: BaseDatePickerProps['onFieldChange']
  fieldName: string
  setIsOpen: (open: boolean) => void
}

function startOfLocalDate(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function normalizeSelectedDate(selected: Date, currentDate?: Date, minDate?: Date): Date {
  const now = new Date()
  const today = startOfLocalDate(now)
  let selectedDateOnly = startOfLocalDate(selected)
  let date = selected

  if (minDate === undefined && selectedDateOnly < today) {
    date = new Date(now)
    selectedDateOnly = startOfLocalDate(date)
  }

  if (selectedDateOnly.getTime() === today.getTime()) {
    date.setHours(23, 59, 59, 999)
  } else {
    const source = currentDate || now
    date.setHours(source.getHours(), source.getMinutes(), source.getSeconds(), source.getMilliseconds())
  }
  return date
}

function clearSelectedDate(actions: DatePickerActions) {
  actions.setInternalDate(undefined)
  actions.onDateChange(undefined)
  actions.onFieldChange?.(actions.fieldName, undefined)
}

function applySelectedDate(date: Date | undefined, actions: DatePickerActions) {
  const { currentDate, minDate, useUtcTimestamp, setInternalDate, onDateChange, onFieldChange, fieldName, setIsOpen } = actions
  if (!date) return clearSelectedDate(actions)

  const selected = normalizeSelectedDate(date, currentDate, minDate)
  setInternalDate(selected)
  const value = serializeDatePickerValue(selected, { useUtcTimestamp })
  onDateChange(selected)
  onFieldChange?.(fieldName, value)
  setTimeout(() => setIsOpen(false), 0)
}

function useDateSelection(actions: DatePickerActions) {
  const { currentDate, minDate, useUtcTimestamp, onDateChange, onFieldChange, fieldName } = actions
  const selectDate = useCallback(
    (date: Date | undefined) => applySelectedDate(date, actions),
    [onDateChange, onFieldChange, fieldName, useUtcTimestamp, minDate, currentDate],
  )
  const handleDateSelectWrapper = useCallback((date: Date | undefined) => selectDate(date), [selectDate])
  return { selectDate, handleDateSelectWrapper }
}

function dateWithTime(current: Date, value: string): Date {
  const [hours, minutes] = value.split(':')
  const newDate = new Date(current)
  newDate.setHours(parseInt(hours), parseInt(minutes))

  const now = new Date()
  if (newDate.toDateString() === now.toDateString() && newDate < now) newDate.setTime(now.getTime())
  return newDate
}

function useTimeSelection(actions: DatePickerActions) {
  const { currentDate, useUtcTimestamp, setInternalDate, onDateChange, onFieldChange, fieldName } = actions
  return useCallback((event: ChangeEvent<HTMLInputElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (!currentDate || !event.target.value) return

    const newDate = dateWithTime(currentDate, event.target.value)
    const value = serializeDatePickerValue(newDate, { useUtcTimestamp })
    setInternalDate(newDate)
    onDateChange(newDate)
    onFieldChange?.(fieldName, value)
  }, [currentDate, onDateChange, onFieldChange, fieldName, useUtcTimestamp])
}

function useRangeSelection(onRangeChange: SetRange | undefined, setInternalRange: SetRange, setIsOpen: (open: boolean) => void) {
  return useCallback((selectedRange: DateRange | undefined) => {
    setInternalRange(selectedRange)
    onRangeChange?.(selectedRange)
    if (selectedRange?.from && selectedRange?.to) setIsOpen(false)
  }, [onRangeChange])
}

function useDateFormat(customFormatDate: BaseDatePickerProps['formatDate'], isPersianCalendar: boolean, showTime: boolean) {
  return useCallback(
    (date: Date) => customFormatDate ? customFormatDate(date) : formatDateByLocale(date, isPersianCalendar, showTime),
    [customFormatDate, isPersianCalendar, showTime],
  )
}

function useDateDisabled(mode: DatePickerMode, disableAfter?: Date, minDate?: Date, maxDate?: Date) {
  return useCallback((date: Date) => {
    if (mode === 'range') return Boolean(disableAfter && date > disableAfter)
    if (mode === 'single') return isDateDisabled(date, minDate, maxDate)
    return false
  }, [mode, disableAfter, minDate, maxDate])
}

type PickerViewProps = Pick<BaseDatePickerProps, 'label' | 'placeholder' | 'className' | 'align' | 'side'> & {
  t: PickerTranslate
  isOpen: boolean
  setIsOpen: (open: boolean) => void
  isPersianCalendar: boolean
  formatDate: NonNullable<BaseDatePickerProps['formatDate']>
}

type RangePickerViewProps = PickerViewProps & {
  displayRange?: DateRange
  handleRangeSelect: SetRange
  numberOfMonths: number
  disableAfter?: Date
}

type SinglePickerViewProps = PickerViewProps & {
  date?: Date | null
  internalDate?: Date
  isRTL: boolean
  minDate?: Date
  maxDate?: Date
  isMobile: boolean
  showTime: boolean
  popoverAlignDesktop: DatePickerAlign
  popoverSideDesktop: DatePickerSide
  resolvedTheme: 'light' | 'dark'
  now: Date
  actions: DatePickerActions
  dateDisabled: (date: Date) => boolean
  handleDateSelect: SetDate
  handleDateSelectWrapper: SetDate
  handleTimeChange: (event: ChangeEvent<HTMLInputElement>) => void
}

type SingleCalendarProps = Pick<SinglePickerViewProps, 'isPersianCalendar' | 'handleDateSelectWrapper' | 'dateDisabled' | 'minDate' | 'maxDate' | 'now'> & { displayDate?: Date }

function SingleDateCalendar(props: SingleCalendarProps) {
  const { isPersianCalendar, displayDate, handleDateSelectWrapper, dateDisabled, minDate, maxDate, now } = props
  return (
    <>
    {isPersianCalendar ? (
      <PersianCalendar
        mode="single"
        selected={displayDate}
        onSelect={handleDateSelectWrapper}
        disabled={dateDisabled}
        captionLayout="dropdown"
        defaultMonth={displayDate || now}
        startMonth={minDate || new Date(now.getFullYear(), 0, 1)}
        endMonth={maxDate || new Date(now.getFullYear() + 15, 11, 31)}
        formatters={{
          formatMonthDropdown: date => date.toLocaleString('fa-IR', { month: 'short' }),
        }}
      />
    ) : (
      <Calendar
        mode="single"
        selected={displayDate}
        onSelect={handleDateSelectWrapper}
        disabled={dateDisabled}
        captionLayout="dropdown"
        defaultMonth={displayDate || now}
        startMonth={minDate || new Date(now.getFullYear(), 0, 1)}
        endMonth={maxDate || new Date(now.getFullYear() + 15, 11, 31)}
        formatters={{
          formatMonthDropdown: date => date.toLocaleString('default', { month: 'short' }),
        }}
      />
    )}
    </>
  )
}

const expiryShortcuts = [
  { label: '+7d', days: 7 },
  { label: '+1m', days: 30 },
  { label: '+2m', days: 60 },
  { label: '+3m', days: 90 },
  { label: '+1y', days: 365 },
]

function ExpiryShortcut({ label, days, baseDate, onSelect }: typeof expiryShortcuts[number] & { baseDate: Date; onSelect: SetDate }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="text-muted-foreground hover:text-foreground h-5 px-1.5 text-[10px]"
      onClick={event => {
        event.preventDefault()
        event.stopPropagation()
        const target = new Date(parseDateInput(baseDate).add(days, 'day').valueOf())
        onSelect(target)
      }}
    >
      {label}
    </Button>
  )
}

function pickerTimeValue(date?: Date): string {
  if (!date) return ''
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}

function ExpiryTimeControls({ displayDate, now, resolvedTheme, handleDateSelect, handleTimeChange }: Pick<SinglePickerViewProps, 'now' | 'resolvedTheme' | 'handleDateSelect' | 'handleTimeChange'> & { displayDate?: Date }) {
  return (
    <>
      <div dir="ltr" className="hidden flex-wrap items-center gap-1 border-t p-2 lg:flex">
        {expiryShortcuts.map(shortcut => <ExpiryShortcut key={shortcut.label} {...shortcut} baseDate={displayDate || now} onSelect={handleDateSelect} />)}
      </div>
      <div className="flex items-center gap-4 border-t p-3">
        <Input
          type="time"
          value={pickerTimeValue(displayDate)}
          onChange={handleTimeChange}
          className={cn(
            'w-full [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-100 [&::-webkit-calendar-picker-indicator]:brightness-0 [&::-webkit-calendar-picker-indicator]:hue-rotate-0 [&::-webkit-calendar-picker-indicator]:saturate-100',
            resolvedTheme === 'dark' && '[&::-webkit-calendar-picker-indicator]:invert',
          )}
          style={{ colorScheme: resolvedTheme }}
          dir="ltr"
        />
      </div>
    </>
  )
}

type SingleDatePickerTriggerProps = Pick<SinglePickerViewProps, 'actions' | 'formatDate' | 'isRTL' | 'placeholder' | 'label' | 't'> & { displayDate?: Date }

function SingleDatePickerTrigger({ actions, formatDate, isRTL, placeholder, label, t, displayDate }: SingleDatePickerTriggerProps) {
  const { setInternalDate, onDateChange: handleSingleDateChange, onFieldChange, fieldName } = actions
  const clearDate = useCallback(() => {
    setInternalDate(undefined)
    handleSingleDateChange(undefined)
    onFieldChange?.(fieldName, undefined)
  }, [handleSingleDateChange, onFieldChange, fieldName])

  const handleClearClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      clearDate()
    },
    [clearDate],
  )

  const handleClearKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      clearDate()
    },
    [clearDate],
  )
  return (
    <PopoverTrigger asChild>
      <Button dir="ltr" type="button" variant="outline" size="sm" className={cn('w-full justify-start font-normal', isRTL ? 'text-right' : 'text-left', !displayDate && 'text-muted-foreground')}>
        {displayDate ? formatDate(displayDate) : <span>{placeholder || label || t('timeSelector.pickDate')}</span>}
        <div className="ml-auto flex items-center gap-1">
          {displayDate && (
            <span
              role="button"
              tabIndex={0}
              onClick={handleClearClick}
              onKeyDown={handleClearKeyDown}
              className="focus:ring-ring rounded-sm opacity-50 hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-none"
              aria-label={t('clear', { defaultValue: 'Clear' })}
            >
              <X className="h-4 w-4" />
            </span>
          )}
          <CalendarIcon className="h-4 w-4 opacity-50" />
        </div>
      </Button>
    </PopoverTrigger>
  )
}

function SingleDatePickerView(props: SinglePickerViewProps) {
  const {
    t, date, internalDate, isRTL, label, placeholder, className, isOpen, setIsOpen, formatDate,
    isMobile, align, side, popoverAlignDesktop, popoverSideDesktop, isPersianCalendar, now, showTime,
    minDate, maxDate, resolvedTheme, dateDisabled, handleDateSelect, handleDateSelectWrapper, handleTimeChange,
  } = props
  const displayDate = internalDate || (date ? new Date(date) : undefined)


  return (
    <div className={cn('grid gap-2', className)}>
      {label && <label className="text-sm font-medium">{label}</label>}
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <SingleDatePickerTrigger actions={props.actions} {...{ formatDate, isRTL, placeholder, label, t, displayDate }} />
        <PopoverContent
          className={cn('w-auto p-0', isMobile && 'max-w-[calc(100vw-1.5rem)]')}
          align={align ? align : isMobile ? 'end' : popoverAlignDesktop}
          side={side ? side : isMobile ? 'bottom' : popoverSideDesktop}
          sideOffset={4}
          collisionPadding={isMobile ? 20 : 12}
          onInteractOutside={() => {
            setIsOpen(false)
          }}
          onEscapeKeyDown={() => setIsOpen(false)}
        >
          <SingleDateCalendar {...{ isPersianCalendar, displayDate, handleDateSelectWrapper, dateDisabled, minDate, maxDate, now }} />
          {showTime && <ExpiryTimeControls {...{ displayDate, now, resolvedTheme, handleDateSelect, handleTimeChange }} />}
        </PopoverContent>
      </Popover>
    </div>
  )
}

function RangeDatePickerView(props: RangePickerViewProps) {
  const { t, displayRange, className, label, isOpen, setIsOpen, formatDate, isPersianCalendar, placeholder,
    align, side, handleRangeSelect, numberOfMonths, disableAfter } = props
  return (
    <div className={cn('grid gap-2', className)}>
      {label && <label className="text-sm font-medium">{label}</label>}
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger asChild>
          <Button id="date" type="button" variant="outline" size="sm" className={cn('w-full justify-start overflow-hidden text-left font-normal', !displayRange && 'text-muted-foreground')}>
            <CalendarIcon className="mr-2 h-4 w-4 flex-shrink-0" />
            {displayRange?.from ? (
              displayRange.to ? (
                <span className="truncate">
                  <span className="hidden sm:inline">
                    {formatDate(displayRange.from)} - {formatDate(displayRange.to)}
                  </span>
                  <span className="sm:hidden">
                    {formatDateShort(displayRange.from, isPersianCalendar)} - {formatDateShort(displayRange.to, isPersianCalendar)}
                  </span>
                </span>
              ) : (
                <span className="truncate">
                  <span className="hidden sm:inline">{formatDate(displayRange.from)}</span>
                  <span className="sm:hidden">{formatDateShort(displayRange.from, isPersianCalendar)}</span>
                </span>
              )
            ) : (
              <span className="truncate">{placeholder || t('timeSelector.pickDate')}</span>
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align={align ? align : 'start'} side={side ? side : 'bottom'} sideOffset={4} collisionPadding={8}>
          {isPersianCalendar ? (
            <PersianCalendar
              mode="range"
              defaultMonth={displayRange?.from}
              selected={displayRange}
              onSelect={handleRangeSelect}
              numberOfMonths={numberOfMonths}
              disabled={disableAfter ? { after: disableAfter } : undefined}
            />
          ) : (
            <Calendar
              mode="range"
              defaultMonth={displayRange?.from}
              selected={displayRange}
              onSelect={handleRangeSelect}
              numberOfMonths={numberOfMonths}
              disabled={disableAfter ? { after: disableAfter } : undefined}
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}

/**
 * Centralized Date Picker Component
 * Supports both single date and date range selection modes
 * Includes Persian/Gregorian calendar support, time input, and validation
 */
export function DatePicker({
  mode,
  onDateChange,
  onRangeChange,
  date,
  range,
  showTime = false,
  useUtcTimestamp = false,
  label,
  placeholder,
  minDate,
  maxDate,
  defaultRange,
  disableAfter,
  numberOfMonths = mode === 'range' ? 2 : 1,
  className,
  open: controlledOpen,
  onOpenChange,
  formatDate: customFormatDate,
  fieldName = 'date',
  onFieldChange,
  align,
  side,
  popoverAlignDesktop = 'end',
  popoverSideDesktop = 'bottom',
}: DatePickerProps) {
  const { t, i18n } = useTranslation()
  const dir = useDirDetection()
  const handleSingleDateChange = onDateChange ?? (() => undefined)
  const [datePreference, setDatePreference] = useState<DatePickerPreference>('locale')
  const isPersianCalendar = datePreference === 'persian' || (datePreference === 'locale' && isPersianLocaleLanguage(i18n.resolvedLanguage ?? i18n.language))
  const isMobile = useIsMobile()
  const { resolvedTheme } = useTheme()
  const { isOpen, setIsOpen } = useDatePickerOpen(controlledOpen, onOpenChange)
  const [internalDate, setInternalDate] = useInternalDate(date)
  const [internalRange, setInternalRange] = useInternalRange(mode, range, defaultRange, onRangeChange)
  useStoredDatePreference(setDatePreference)

  const actions = { currentDate: internalDate, minDate, useUtcTimestamp, setInternalDate, onDateChange: handleSingleDateChange, onFieldChange, fieldName, setIsOpen }
  const { selectDate: handleDateSelect, handleDateSelectWrapper } = useDateSelection(actions)
  const handleTimeChange = useTimeSelection(actions)
  const handleRangeSelect = useRangeSelection(onRangeChange, setInternalRange, setIsOpen)
  const formatDate = useDateFormat(customFormatDate, isPersianCalendar, showTime)
  const dateDisabled = useDateDisabled(mode, disableAfter, minDate, maxDate)
  const now = new Date()
  const common = { t, label, placeholder, className, isOpen, setIsOpen, formatDate, isPersianCalendar, align, side }

  if (mode === 'single') {
    return <SingleDatePickerView
      {...common}
      isRTL={dir === 'rtl'}
      {...{ date, internalDate, isMobile, popoverAlignDesktop, popoverSideDesktop, now, showTime, minDate, maxDate,
        resolvedTheme, dateDisabled, actions, handleDateSelect, handleDateSelectWrapper, handleTimeChange }}
    />
  }

  return <RangeDatePickerView {...common} displayRange={internalRange || range} {...{ handleRangeSelect, numberOfMonths, disableAfter }} />
}

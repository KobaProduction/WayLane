import { DateRange } from 'react-day-picker'
import { Period } from '@/shared/api/generated'
import { format } from 'date-fns'
import { type DateInput, formatOffsetDateTime, parseDateInput, toDisplayDate, toLocalOffsetDateTime, toUnixSeconds } from './dateTimeParsing'

type DatePickerValue = Date | string | number | null | undefined

type DatePickerSerializeOptions = {
  useUtcTimestamp?: boolean
}

const UTC_SUFFIX_PATTERN = /Z$/i

/** True when the app language is Persian (e.g. `fa`, `fa-IR` from i18next or the browser). */
export const isPersianLocaleLanguage = (language: string | undefined): boolean => (language ?? '').toLowerCase().startsWith('fa')

export const serializeDatePickerValue = (value: DateInput, { useUtcTimestamp = false }: DatePickerSerializeOptions = {}): string | number => {
  return useUtcTimestamp ? toUnixSeconds(value) : formatOffsetDateTime(value)
}

export const normalizeDatePickerValueForEditForm = (value: string | number | null | undefined) => {
  if (typeof value === 'string' && UTC_SUFFIX_PATTERN.test(value.trim())) {
    return toLocalOffsetDateTime(value)
  }

  return value
}

function validDisplayDate(value: string | number): Date | null {
  try {
    const parsed = parseDateInput(value)
    return parsed.isValid() ? toDisplayDate(value) : null
  } catch {
    return null
  }
}

export const toDatePickerDisplayDate = (value: unknown): Date | null => {
  if (value instanceof Date) return value
  if (typeof value === 'string') {
    const trimmedValue = value.trim()
    return trimmedValue === '' ? null : validDisplayDate(trimmedValue)
  }
  return typeof value === 'number' ? validDisplayDate(value) : null
}

function serializeValidDate(value: DateInput, options: DatePickerSerializeOptions): string | number | undefined {
  try {
    const parsed = parseDateInput(value)
    return parsed.isValid() ? serializeDatePickerValue(value, options) : undefined
  } catch {
    return undefined
  }
}

export const normalizeDatePickerValueForSubmit = (value: DatePickerValue | '', options: DatePickerSerializeOptions = {}): string | number | undefined => {
  if (typeof value === 'string') {
    const trimmedValue = value.trim()
    return trimmedValue === '' ? 0 : serializeValidDate(trimmedValue, options)
  }
  if (value instanceof Date || typeof value === 'number') return serializeValidDate(value, options)
  return undefined
}

/**
 * Determines the appropriate period (hour or day) based on the date range
 * @param range - The date range to analyze
 * @returns Period.hour if range is <= 2 days, Period.day otherwise
 */
export const getPeriodFromDateRange = (range?: DateRange): Period => {
  if (!range?.from || !range?.to) {
    return Period.hour // Default to hour if no range
  }
  const diffTime = Math.abs(range.to.getTime() - range.from.getTime())
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
  if (diffDays <= 2) {
    return Period.hour
  }
  return Period.day
}

/**
 * Formats a date based on locale (Persian or Gregorian)
 * @param date - The date to format
 * @param isPersianLocale - Whether to use Persian locale
 * @param includeTime - Whether to include time in the format
 * @returns Formatted date string
 */
function formatNumericDateTime(date: Date, locale: string): string {
  const dateLabel = date.toLocaleDateString(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const timeLabel = date.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return dateLabel + ' ' + timeLabel
}

export const formatDateByLocale = (date: Date, isPersianLocale: boolean, includeTime: boolean = false): string => {
  if (includeTime) return formatNumericDateTime(date, isPersianLocale ? 'fa-IR' : 'sv-SE')
  if (isPersianLocale) {
    return new Intl.DateTimeFormat('fa-IR', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(date)
  }

  return format(date, 'LLL dd, y')
}

/**
 * Formats a date in a shorter format for mobile/responsive display
 * @param date - The date to format
 * @param isPersianLocale - Whether to use Persian locale
 * @returns Short formatted date string (e.g., "Nov 06" or "06/11")
 */
export const formatDateShort = (date: Date, isPersianLocale: boolean): string => {
  if (isPersianLocale) {
    return date.toLocaleDateString('fa-IR', {
      month: '2-digit',
      day: '2-digit',
    })
  }
  return format(date, 'MMM dd')
}

/**
 * Formats a date for chart tooltips based on period and locale
 * @param date - The date to format
 * @param period - The period type ('hour' or 'day')
 * @param isPersianLocale - Whether to use Persian locale
 * @param isToday - Whether the date is today
 * @returns Formatted date string for tooltip
 */
export const formatDateForTooltip = (date: Date, period: 'hour' | 'day', isPersianLocale: boolean, isToday: boolean = false): string => {
  const locale = isPersianLocale ? 'fa-IR' : 'en-US'
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }

  if (period === 'day' && isToday) {
    return new Date().toLocaleString(locale, options).replace(',', '')
  } else if (period === 'day') {
    const localDate = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0)
    return localDate.toLocaleString(locale, options).replace(',', '')
  } else {
    // hourly or other: use actual time from data
    return date.toLocaleString(locale, options).replace(',', '')
  }
}

/**
 * Validates if a date should be disabled (for expiry date pickers)
 * @param date - The date to validate
 * @param minDate - Optional minimum date (defaults to today)
 * @param maxDate - Optional maximum date (defaults to 15 years from now)
 * @returns true if the date should be disabled
 */
export const isDateDisabled = (date: Date, minDate?: Date, maxDate?: Date): boolean => {
  const now = new Date()
  const today = localDayStart(now)
  const compareDate = localDayStart(date)

  const min = minDate || today
  if (compareDate < localDayStart(min)) return true

  const max = maxDate || new Date(now.getFullYear() + 15, 11, 31)
  if (compareDate > localDayStart(max)) return true

  // Cleanup settings may supply a past minimum and should skip the expiry calendar.
  return !minDate && isPastExpiryCalendarDate(date, compareDate, now, today)
}

function localDayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function isPastExpiryCalendarDate(date: Date, compareDate: Date, now: Date, today: Date): boolean {
  if (date.getFullYear() !== now.getFullYear()) return false
  if (date.getMonth() < now.getMonth()) return true
  return date.getMonth() === now.getMonth() && compareDate < today
}

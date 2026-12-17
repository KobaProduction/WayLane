import dayjs from './dayjs'
import { useTranslation } from 'react-i18next'
import { formatUtcStartOfDay } from './utcDateTime'

// Helper function to convert timestamp to ISO string
function timestampToISO(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString()
}

// Helper function to convert ISO string to timestamp
function isoToTimestamp(isoString: string): number {
  return Math.floor(new Date(isoString).getTime() / 1000)
}

type Translate = ReturnType<typeof useTranslation>['t']
type ExpiryStatus = '' | 'expires' | 'expired'
type RelativeExpiry = { status: ExpiryStatus; time: string }
type TimeUnit = 'day' | 'days' | 'hour' | 'hours' | 'min' | 'mins' | 'second' | 'seconds'

const DAY_SECONDS = 24 * 60 * 60
const HOUR_SECONDS = 60 * 60
const MINUTE_SECONDS = 60

function unitText(count: number, singular: TimeUnit, plural: TimeUnit, t: Translate): string {
  const unit = count === 1 ? singular : plural
  return `${count} ${t(`time.${unit}`)}`
}

function hoursAndMinutes(seconds: number, t: Translate): string {
  const totalSeconds = Math.max(1, Math.round(seconds))
  const hours = Math.floor(totalSeconds / HOUR_SECONDS)
  const minutes = Math.floor((totalSeconds % HOUR_SECONDS) / MINUTE_SECONDS)
  const hoursLabel = unitText(hours, 'hour', 'hours', t)
  return minutes > 0 ? `${hoursLabel}, ${unitText(minutes, 'min', 'mins', t)}` : hoursLabel
}

function minutesAndSeconds(seconds: number, t: Translate): string {
  const totalSeconds = Math.max(1, Math.round(seconds))
  const minutes = Math.floor(totalSeconds / MINUTE_SECONDS)
  const remainder = totalSeconds % MINUTE_SECONDS
  const minutesLabel = unitText(minutes, 'min', 'mins', t)
  return remainder > 0 ? `${minutesLabel}, ${unitText(remainder, 'second', 'seconds', t)}` : minutesLabel
}

function durationText(diffSeconds: number, t: Translate): string {
  if (diffSeconds >= DAY_SECONDS) return unitText(Math.round(diffSeconds / DAY_SECONDS), 'day', 'days', t)
  if (diffSeconds >= HOUR_SECONDS) return hoursAndMinutes(diffSeconds, t)
  if (diffSeconds >= MINUTE_SECONDS) return minutesAndSeconds(diffSeconds, t)
  return unitText(Math.round(diffSeconds), 'second', 'seconds', t)
}

export const useRelativeExpiryDate = (expiryDate: string | number | null | undefined, referenceStatus?: string | null): RelativeExpiry => {
  const { t } = useTranslation()
  if (!expiryDate) return { status: '', time: '' }

  const target = dateUtils.toDayjs(expiryDate)
  const now = dayjs()
  const rawDiffSeconds = target.diff(now, 'second', true)
  const shouldClampExpiredSkew = referenceStatus === 'expired' && rawDiffSeconds > 0 && rawDiffSeconds <= 300

  const isAfter = shouldClampExpiredSkew ? false : target.isAfter(now)
  const status = isAfter ? 'expires' : 'expired'
  const diffSeconds = shouldClampExpiredSkew ? 0 : Math.abs(rawDiffSeconds)
  if (diffSeconds < 1) return { status, time: t('time.justNow') }

  const text = durationText(diffSeconds, t)
  return { status, time: `${text}${isAfter ? '' : ` ${t('time.ago')}`}` }
}

// Export helper functions for use in other components
export const dateUtils = {
  timestampToISO,
  isoToTimestamp,

  getCurrentISOTime: () => {
    return dayjs().toISOString() // ISO in UTC (standard)
  },

  getSystemTimeZone: () => {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || dayjs.tz.guess()
  },

  toSystemTimezoneDayjs: (date: string | number | Date) => {
    const systemTimezone = dateUtils.getSystemTimeZone()
    if (typeof date === 'string') return dayjs.utc(date).tz(systemTimezone)
    if (typeof date === 'number') return dayjs.unix(date).tz(systemTimezone)
    return dayjs(date).tz(systemTimezone)
  },

  toSystemTimezoneISO: (date: string | number | Date) => {
    return dateUtils.toSystemTimezoneDayjs(date).format('YYYY-MM-DDTHH:mm:ssZ')
  },

  // UTC conversions are kept in utcDateTime helpers to avoid mixing conversion concerns.
  toUTCDayStartISO: (date: string | number | Date) => {
    return formatUtcStartOfDay(date)
  },

  formatDate: (date: string | number | Date) => {
    const d = typeof date === 'string' ? dayjs.utc(date).local() : typeof date === 'number' ? dayjs.unix(date).local() : dayjs(date).local()

    return d.format('YYYY-MM-DD HH:mm:ss')
  },

  toDayjs: (date: string | number | Date) => {
    return typeof date === 'string' ? dayjs.utc(date).local() : typeof date === 'number' ? dayjs.unix(date).local() : dayjs(date).local()
  },

  isValidDate: (date: string | number | Date) => {
    const d = typeof date === 'string' ? new Date(date) : typeof date === 'number' ? new Date(date * 1000) : date

    return !isNaN(d.getTime())
  },

  daysToSeconds: (days: number | undefined): number | undefined => {
    if (days === undefined || days === null || days === 0) return undefined
    return Math.round(Number(days) * 24 * 60 * 60)
  },

  secondsToDays: (seconds: number | undefined): number | undefined => {
    if (seconds === undefined || seconds === null || seconds === 0) return undefined
    return Math.round(Number(seconds) / (24 * 60 * 60))
  },
}

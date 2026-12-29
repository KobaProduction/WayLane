export const minuteMs = 60_000
const hour = 60
const day = 24 * hour
const month = 30 * day

export function trafficAge(minutes: number, locale: string) {
  if (minutes < 1) return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'second')

  const elapsed = new Intl.RelativeTimeFormat(locale)
  if (minutes < hour) return elapsed.format(-minutes, 'minute')
  if (minutes < day) return elapsed.format(-Math.floor(minutes / hour), 'hour')
  if (minutes < month) return elapsed.format(-Math.floor(minutes / day), 'day')
  return elapsed.format(-Math.floor(minutes / month), 'month')
}

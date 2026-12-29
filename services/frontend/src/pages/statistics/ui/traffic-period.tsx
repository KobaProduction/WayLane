import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, CalendarDays, Check, ChevronDown } from 'lucide-react'
import { rankingQuery, type RankingFilters } from '@/entities/usage-analytics'
import { Button } from '@/shared/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { noExclusions } from '../model/traffic-ranking'
import { StatisticsInput } from './statistics-fields'

type Props = { filters: RankingFilters; patch: (change: Partial<RankingFilters>) => void }
const windows = [
  ['today', 'statisticsSections.today'], ['1', 'trafficView.day'], ['7', 'statisticsSections.weekWindow'],
  ['30', 'statisticsSections.monthWindow'], ['90', 'statisticsSections.quarterWindow'],
  ['all', 'statisticsSections.allTime'], ['custom', 'statisticsSections.customWindow'],
]

function CustomPeriod({ filters, patch }: Props) {
  const { t } = useTranslation()
  const [start, setStart] = useState(filters.start)
  const [end, setEnd] = useState(filters.end)
  const [invalid, setInvalid] = useState(false)
  const change = { span: 'custom', start, end }
  return <form className="space-y-3 px-2 pb-2 [&_label]:block" onSubmit={event => {
    event.preventDefault()
    if (!rankingQuery({ ...filters, ...change }, noExclusions(), 0, Date.now())) return setInvalid(true)
    patch(change)
  }}>
    <StatisticsInput label={t('statisticsSections.fromLocal')} type="datetime-local" value={start}
      required onChange={event => { setStart(event.target.value); setInvalid(false) }} />
    <StatisticsInput label={t('statisticsSections.toExclusiveLocal')} type="datetime-local" value={end}
      required onChange={event => { setEnd(event.target.value); setInvalid(false) }} />
    {invalid && <p role="alert" className="text-sm text-destructive">{t('trafficView.invalid')}</p>}
    <Button className="w-full" type="submit">{t('apply')}</Button>
  </form>
}

function PeriodMenu({ filters, patch }: Props) {
  const { t } = useTranslation()
  const [custom, setCustom] = useState(false)
  if (custom) return <>
    <Button size="sm" variant="ghost" onClick={() => setCustom(false)}><ArrowLeft className="rtl:rotate-180" />{t('statisticsSections.period')}</Button>
    <CustomPeriod filters={filters} patch={patch} />
  </>
  return <>
    <div className="grid gap-0.5">
      {windows.map(([span, key]) => <Button key={span} variant="ghost" size="sm"
        className="justify-between font-normal" aria-pressed={span === filters.span}
        onClick={() => span === 'custom' ? setCustom(true) : patch({ span, period: ['today', '1'].includes(span) ? 'hour' : 'day' })}>
        {t(key)}
        {span === filters.span && <Check className="size-4 text-primary" />}
      </Button>)}
    </div>
  </>
}

export function TrafficPeriod({ filters, patch }: Props) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const custom = filters.span === 'custom'
  const format = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' })
  const compact = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' })
  const range = (formatter: Intl.DateTimeFormat) => formatter.format(new Date(filters.start)) + ' – ' + formatter.format(new Date(filters.end))
  const label = custom ? range(format) : t(windows.find(([span]) => span === filters.span)?.[1] ?? 'statisticsSections.period')
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button variant="outline" className="h-9 min-w-0 flex-1 justify-between px-3 font-normal sm:flex-initial"
        aria-label={t('statisticsSections.period') + ' · ' + label}>
        <CalendarDays className="size-4 shrink-0 text-muted-foreground" />
        {custom ? <>
          <span className="truncate sm:hidden">{range(compact)}</span>
          <span className="hidden truncate sm:inline">{label}</span>
        </> : <span className="truncate">{label}</span>}
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="w-72 space-y-2 p-1.5" aria-label={t('statisticsSections.period')}>
      <PeriodMenu filters={filters} patch={change => { patch(change); setOpen(false) }} />
    </PopoverContent>
  </Popover>
}

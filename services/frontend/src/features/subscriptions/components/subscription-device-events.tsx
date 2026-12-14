import { deviceEventLabel, statusLabel, type DeviceEvent, type DeviceEventSummary } from '@/features/subscriptions/subscription-device-contract'
import { SubscriptionTablePagination } from '@/features/subscriptions/components/subscription-table-pagination'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { MoreHorizontal, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { $fetch } from '@/service/http'

const base = '/api/subscription-access'
type DeviceEventStatus = 'pending' | 'sending' | 'delivered' | 'failed' | 'exhausted'
const statuses: DeviceEventStatus[] = ['pending', 'sending', 'failed', 'delivered', 'exhausted']

type Props = {
  webhookEnabled: boolean
  canUpdate: boolean
}

export function SubscriptionDeviceEvents({ webhookEnabled, canUpdate }: Props) {
  const { t, i18n } = useTranslation()
  const [events, setEvents] = useState<DeviceEvent[] | null>(null)
  const [summary, setSummary] = useState<DeviceEventSummary | null>(null)
  const [eventsReadAt, setEventsReadAt] = useState<Date | null>(null)
  const [summaryReadAt, setSummaryReadAt] = useState<Date | null>(null)
  const [filter, setFilter] = useState('all')
  const [errors, setErrors] = useState<Array<'journalFailed' | 'summaryFailed'>>([])
  const [loading, setLoading] = useState(false)
  const [acting, setActing] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [detailEvent, setDetailEvent] = useState<DeviceEvent | null>(null)
  const [retryConfirmOpen, setRetryConfirmOpen] = useState(false)
  const [requeueTarget, setRequeueTarget] = useState<DeviceEvent | null>(null)
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(20)
  const generation = useRef(0)

  const formatDate = (value?: Date | string | null) => value
    ? new Date(value).toLocaleString(i18n.resolvedLanguage ?? i18n.language)
    : '—'

  const refresh = useCallback(async () => {
    const request = ++generation.current
    setLoading(true)
    const outcomes = await Promise.allSettled([
      $fetch<DeviceEvent[]>(base + '/device-events'),
      $fetch<DeviceEventSummary>(base + '/device-events/summary'),
    ])
    if (request !== generation.current) return
    const [rows, totals] = outcomes
    const problems: Array<'journalFailed' | 'summaryFailed'> = []
    if (rows.status === 'fulfilled') {
      setEvents(rows.value)
      setEventsReadAt(new Date())
    } else problems.push('journalFailed')
    if (totals.status === 'fulfilled') {
      setSummary(totals.value)
      setSummaryReadAt(new Date())
    } else problems.push('summaryFailed')
    setErrors(problems)
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh()
    return () => { generation.current += 1 }
  }, [refresh])

  async function retryPending() {
    if (acting || !canUpdate || !webhookEnabled) return
    setActing(true)
    try {
      const outcome = await $fetch<{ selected: number; delivered: number; failed?: number }>(base + '/device-events/retry', { method: 'POST' })
      const detail = `${t('subscriptionDeviceEvents.ui.resultChecked')}: ${outcome.selected}. ${t('subscriptionDeviceEvents.ui.resultDelivered')}: ${outcome.delivered}. ${t('subscriptionDeviceEvents.ui.resultFailed')}: ${outcome.failed ?? outcome.selected - outcome.delivered}.`
      setResult(detail)
      toast.success(t('subscriptionDeviceEvents.ui.retrySuccess'))
      await refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('subscriptionDeviceEvents.ui.retryFailed'))
    } finally {
      setActing(false)
      setRetryConfirmOpen(false)
    }
  }

  async function requeueExhausted(event: DeviceEvent) {
    if (acting || !canUpdate || event.status !== 'exhausted') return
    setActing(true)
    try {
      await $fetch(base + '/device-events/' + encodeURIComponent(event.id) + '/requeue', { method: 'POST' })
      toast.success(t('subscriptionDeviceEvents.ui.requeueSuccess'))
      await refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('subscriptionDeviceEvents.ui.requeueFailed'))
    } finally {
      setActing(false)
      setRequeueTarget(null)
    }
  }

  const shown = useMemo(() => (events ?? []).filter(event => filter === 'all' || event.status === filter), [events, filter])
  const eligible = (summary?.pending ?? 0) + (summary?.failed ?? 0)
  const pageCount = Math.max(1, Math.ceil(shown.length / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const visibleEvents = shown.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const statusBadge = (status: string) => {
    const variant = status === 'exhausted' || status === 'failed'
      ? 'destructive'
      : status === 'delivered'
        ? 'secondary'
        : 'outline'
    return <Badge variant={variant}>{t(`subscriptionDeviceEvents.ui.eventState.${status}`, { defaultValue: statusLabel(status) })}</Badge>
  }

  return (
    <div className="space-y-4" data-testid="subscription-device-events">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-semibold">{t('subscriptionDeviceEvents.ui.eventsTitle')}</h3>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{t('subscriptionDeviceEvents.ui.summaryTimestamp')}: {summaryReadAt ? formatDate(summaryReadAt) : '—'}</span>
            <span>{t('subscriptionDeviceEvents.ui.eventsTimestamp')}: {eventsReadAt ? formatDate(eventsReadAt) : '—'}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={loading || acting} onClick={() => void refresh()}>
            <RefreshCw className="mr-1.5 size-4" />
            {loading ? t('subscriptionDeviceEvents.ui.refreshing') : t('subscriptionDeviceEvents.ui.refresh')}
          </Button>
          <Button
            type="button"
            disabled={!canUpdate || !webhookEnabled || acting || loading || summary === null || eligible === 0}
            onClick={() => setRetryConfirmOpen(true)}
          >
            {t('subscriptionDeviceEvents.ui.retry')}
          </Button>
        </div>
      </div>

      {errors.length > 0 && (
        <div role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
          {errors.map(error => <p key={error}>{t(`subscriptionDeviceEvents.ui.${error}`)}</p>)}
          <p>{t('subscriptionDeviceEvents.ui.staleData')}</p>
        </div>
      )}
      {!webhookEnabled && <p className="text-xs text-muted-foreground">{t('subscriptionDeviceEvents.ui.webhookDisabled')}</p>}

      <div className="grid grid-cols-2 overflow-hidden rounded-md border sm:grid-cols-5">
        {statuses.map(status => (
          <div key={status} className="space-y-1 border-b border-r px-3 py-3 last:border-r-0 sm:border-b-0">
            <p className="text-xl font-semibold tabular-nums">{summary === null ? '—' : summary[status] ?? 0}</p>
            <p className="text-xs text-muted-foreground">{t(`subscriptionDeviceEvents.ui.delivery.${status}`)}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="text-sm font-semibold">
          {t('subscriptionDeviceEvents.ui.latestEvents')} <span className="font-normal text-muted-foreground">{t('subscriptionDeviceEvents.ui.upToHundred')}</span>
        </h4>
        <Select value={filter} onValueChange={value => { setFilter(value); setPageIndex(0) }}>
          <SelectTrigger className="w-full sm:w-52" aria-label={t('subscriptionDeviceEvents.ui.filterLabel')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('subscriptionDeviceEvents.ui.allShown')}</SelectItem>
            {statuses.map(status => <SelectItem key={status} value={status}>{t(`subscriptionDeviceEvents.ui.delivery.${status}`)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('subscriptionAccess.ui.deviceEvents.event')}</TableHead>
              <TableHead className="w-[140px]">{t('subscriptionAccess.ui.deviceEvents.status')}</TableHead>
              <TableHead className="w-[90px]">{t('subscriptionDeviceEvents.ui.attempts')}</TableHead>
              <TableHead className="w-[180px]">{t('subscriptionDeviceEvents.ui.created')}</TableHead>
              <TableHead className="w-[180px]">{t('subscriptionDeviceEvents.ui.nextAttempt')}</TableHead>
              <TableHead className="w-[56px] text-right">{t('actions', { defaultValue: 'Actions' })}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && events === null
              ? Array.from({ length: 4 }, (_, index) => (
                <TableRow key={index}>
                  <TableCell colSpan={6}><Skeleton className="h-5 w-full" /></TableCell>
                </TableRow>
              ))
              : visibleEvents.map(event => (
                <TableRow key={event.id} className="cursor-pointer" onClick={() => setDetailEvent(event)}>
                  <TableCell className="font-medium">
                    <Button type="button" variant="link" className="h-auto max-w-full justify-start p-0 text-left text-sm font-medium" onClick={clickEvent => { clickEvent.stopPropagation(); setDetailEvent(event) }}>
                      {t(`subscriptionDeviceEvents.ui.eventKind.${event.event_type}`, { defaultValue: deviceEventLabel(event.event_type) })}
                    </Button>
                  </TableCell>
                  <TableCell>{statusBadge(event.status)}</TableCell>
                  <TableCell className="tabular-nums">{event.attempts}/10</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatDate(event.created_at)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatDate(event.next_attempt_at)}</TableCell>
                  <TableCell className="text-right" onClick={eventClick => eventClick.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon" aria-label={t('actions', { defaultValue: 'Actions' })}>
                          <MoreHorizontal className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setDetailEvent(event)}>{t('view', { defaultValue: 'View' })}</DropdownMenuItem>
                        {event.status === 'exhausted' && canUpdate && (
                          <DropdownMenuItem onSelect={() => setRequeueTarget(event)}>{t('subscriptionDeviceEvents.ui.returnQueue')}</DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            {!loading && visibleEvents.length === 0 && (
              <TableRow>
                <TableCell colSpan={6}>
                  <div className="py-8 text-center text-sm text-muted-foreground">
                    {filter === 'all' ? t('subscriptionDeviceEvents.ui.noneEvents') : t('subscriptionDeviceEvents.ui.noneFiltered')}
                  </div>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <SubscriptionTablePagination
          pageIndex={currentPage}
          pageSize={pageSize}
          total={shown.length}
          onPageChange={setPageIndex}
          onPageSizeChange={size => { setPageSize(size); setPageIndex(0) }}
        />
      </div>

      {result && <p role="status" className="text-sm text-muted-foreground">{result}</p>}

      <Dialog open={detailEvent !== null} onOpenChange={open => { if (!open) setDetailEvent(null) }}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{detailEvent ? t(`subscriptionDeviceEvents.ui.eventKind.${detailEvent.event_type}`, { defaultValue: deviceEventLabel(detailEvent.event_type) }) : ''}</DialogTitle>
            <DialogDescription>{detailEvent ? statusLabel(detailEvent.status) : ''}</DialogDescription>
          </DialogHeader>
          {detailEvent && (
            <dl className="divide-y rounded-md border text-sm">
              {[
                [t('subscriptionAccess.ui.deviceEvents.status'), statusLabel(detailEvent.status)],
                [t('subscriptionDeviceEvents.ui.attempts'), `${detailEvent.attempts}/10`],
                [t('subscriptionDeviceEvents.ui.created'), formatDate(detailEvent.created_at)],
                [t('subscriptionDeviceEvents.ui.deliveredAt'), formatDate(detailEvent.delivered_at)],
                [t('subscriptionDeviceEvents.ui.nextAttempt'), formatDate(detailEvent.next_attempt_at)],
              ].map(([label, value]) => (
                <div key={label} className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('subscriptionDeviceEvents.ui.lastError')}</dt>
                <dd className="break-all font-mono text-xs">{detailEvent.last_error || '—'}</dd>
              </div>
            </dl>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDetailEvent(null)}>{t('subscriptionAccess.ui.close')}</Button>
            {detailEvent?.status === 'exhausted' && canUpdate && (
              <Button type="button" onClick={() => { setRequeueTarget(detailEvent); setDetailEvent(null) }}>{t('subscriptionDeviceEvents.ui.returnQueue')}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={retryConfirmOpen} onOpenChange={setRetryConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionDeviceEvents.ui.retryDialogTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('subscriptionDeviceEvents.ui.retryDialogBefore')}: {eligible}. {t('subscriptionDeviceEvents.ui.retryDialogAfter')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={acting}>{t('subscriptionDeviceEvents.ui.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={acting} onClick={() => void retryPending()}>{t('subscriptionDeviceEvents.ui.startRetry')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={requeueTarget !== null} onOpenChange={open => { if (!open) setRequeueTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionDeviceEvents.ui.returnDialogTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionDeviceEvents.ui.returnDialogDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={acting}>{t('subscriptionDeviceEvents.ui.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={acting} onClick={() => requeueTarget && void requeueExhausted(requeueTarget)}>{t('subscriptionDeviceEvents.ui.returnEvent')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

import { deviceEventLabel, statusLabel, type DeviceEvent } from '../model/subscription-device-contract'
import { useDeviceEventsJournal, type DeviceEventsProps, type DeviceJournalModel } from '../model/use-device-events-journal'
import { SubscriptionTablePagination } from './subscription-table-pagination'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Skeleton } from '@/shared/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { MoreHorizontal, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

type DeviceEventStatus = 'pending' | 'sending' | 'delivered' | 'failed' | 'exhausted'
const statuses: DeviceEventStatus[] = ['pending', 'sending', 'failed', 'delivered', 'exhausted']

function DeviceEventStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation()
  const variant = status === 'exhausted' || status === 'failed'
    ? 'destructive'
    : status === 'delivered'
      ? 'secondary'
      : 'outline'
  return <Badge variant={variant}>{t(`subscriptionDeviceEvents.ui.eventState.${status}`, { defaultValue: statusLabel(status) })}</Badge>
}

function DeviceEventRow({ event, model }: { event: DeviceEvent; model: DeviceJournalModel }) {
  const { t } = useTranslation()
  const { setDetailEvent, formatDate, canUpdate, setRequeueTarget } = model
  return (
    <TableRow className="cursor-pointer" onClick={() => setDetailEvent(event)}>
      <TableCell className="font-medium">
        <Button type="button" variant="link" className="h-auto max-w-full justify-start p-0 text-left text-sm font-medium" onClick={clickEvent => { clickEvent.stopPropagation(); setDetailEvent(event) }}>
          {t(`subscriptionDeviceEvents.ui.eventKind.${event.event_type}`, { defaultValue: deviceEventLabel(event.event_type) })}
        </Button>
      </TableCell>
      <TableCell><DeviceEventStatusBadge status={event.status} /></TableCell>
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
  )
}

function DeviceEventsToolbar({ model }: { model: DeviceJournalModel }) {
  const { t } = useTranslation()
  const { summaryReadAt, eventsReadAt, formatDate, loading, acting, refresh, canUpdate, webhookEnabled, summary, eligible, setRetryConfirmOpen, errors } = model
  return <>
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
  </>
}

function DeviceEventsTable({ model }: { model: DeviceJournalModel }) {
  const { t } = useTranslation()
  const { filter, setFilter, setPageIndex, loading, events, visibleEvents, currentPage, pageSize, shown, setPageSize } = model
  return <>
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
            : visibleEvents.map(event => <DeviceEventRow key={event.id} event={event} model={model} />)}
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
  </>
}

function DeviceEventDetails({ model }: { model: DeviceJournalModel }) {
  const { t } = useTranslation()
  const { detailEvent, setDetailEvent, formatDate, canUpdate, setRequeueTarget } = model
  return (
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
  )
}

function DeviceEventConfirmationDialogs({ model }: { model: DeviceJournalModel }) {
  const { t } = useTranslation()
  const { retryConfirmOpen, setRetryConfirmOpen, eligible, acting, retryPending, requeueTarget, setRequeueTarget, requeueExhausted } = model
  return <>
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
  </>
}

export function SubscriptionDeviceEvents(props: DeviceEventsProps) {
  const { t, i18n } = useTranslation()
  const model = useDeviceEventsJournal(props, t, i18n.resolvedLanguage ?? i18n.language)
  const { result } = model
  return (
    <div className="space-y-4" data-testid="subscription-device-events">
      <DeviceEventsToolbar model={model} />
      <DeviceEventsTable model={model} />
      {result && <p role="status" className="text-sm text-muted-foreground">{result}</p>}
      <DeviceEventDetails model={model} />
      <DeviceEventConfirmationDialogs model={model} />
    </div>
  )
}

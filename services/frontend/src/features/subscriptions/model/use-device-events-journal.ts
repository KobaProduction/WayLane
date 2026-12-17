import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import type { DeviceEvent, DeviceEventSummary } from './subscription-device-contract'

const base = '/api/subscription-access'
type JournalProblem = 'journalFailed' | 'summaryFailed'

export type DeviceEventsProps = {
  webhookEnabled: boolean
  canUpdate: boolean
}

function useJournalState() {
  const [events, setEvents] = useState<DeviceEvent[] | null>(null)
  const [summary, setSummary] = useState<DeviceEventSummary | null>(null)
  const [eventsReadAt, setEventsReadAt] = useState<Date | null>(null)
  const [summaryReadAt, setSummaryReadAt] = useState<Date | null>(null)
  const [errors, setErrors] = useState<JournalProblem[]>([])
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  return {
    events, setEvents, summary, setSummary, eventsReadAt, setEventsReadAt, summaryReadAt, setSummaryReadAt, errors, setErrors,
    loading, setLoading, generation,
  }
}

function applyJournalOutcome<T>(outcome: PromiseSettledResult<T>, setValue: (value: T) => void, setRead: (date: Date) => void) {
  if (outcome.status !== 'fulfilled') return false
  setValue(outcome.value)
  setRead(new Date())
  return true
}

function useJournalReads() {
  const state = useJournalState()
  const { generation, setLoading, setEvents, setEventsReadAt, setSummary, setSummaryReadAt, setErrors } = state
  const refresh = useCallback(async () => {
    const request = ++generation.current
    setLoading(true)
    const [rows, totals] = await Promise.allSettled([
      $fetch<DeviceEvent[]>(base + '/device-events'),
      $fetch<DeviceEventSummary>(base + '/device-events/summary'),
    ])
    if (request !== generation.current) return
    const problems: JournalProblem[] = []
    if (!applyJournalOutcome(rows, setEvents, setEventsReadAt)) problems.push('journalFailed')
    if (!applyJournalOutcome(totals, setSummary, setSummaryReadAt)) problems.push('summaryFailed')
    setErrors(problems)
    setLoading(false)
  }, [generation, setLoading, setEvents, setEventsReadAt, setSummary, setSummaryReadAt, setErrors])
  useAutomaticJournalRefresh(generation, refresh)
  return { ...state, refresh }
}

function useAutomaticJournalRefresh(generation: RefObject<number>, refresh: () => Promise<void>) {
  useEffect(() => {
    void refresh()
    return () => { generation.current += 1 }
  }, [generation, refresh])
}

function useActionsState() {
  const [acting, setActing] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [detailEvent, setDetailEvent] = useState<DeviceEvent | null>(null)
  const [retryConfirmOpen, setRetryConfirmOpen] = useState(false)
  const [requeueTarget, setRequeueTarget] = useState<DeviceEvent | null>(null)
  return { acting, setActing, result, setResult, detailEvent, setDetailEvent, retryConfirmOpen, setRetryConfirmOpen, requeueTarget, setRequeueTarget }
}

type ActionsState = ReturnType<typeof useActionsState>
type DoRefresh = ReturnType<typeof useJournalReads>['refresh']

function retryHandler({ canUpdate, webhookEnabled }: DeviceEventsProps, state: ActionsState, refresh: DoRefresh, t: TFunction) {
  const { acting, setActing, setResult, setRetryConfirmOpen } = state
  return async function retryPending() {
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
}

function requeueHandler(canUpdate: boolean, state: ActionsState, refresh: DoRefresh, t: TFunction) {
  const { acting, setActing, setRequeueTarget } = state
  return async function requeueExhausted(event: DeviceEvent) {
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
}

function useJournalPagination(events: DeviceEvent[] | null) {
  const [filter, setFilter] = useState('all')
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(20)
  const shown = useMemo(() => (events ?? []).filter(event => filter === 'all' || event.status === filter), [events, filter])
  const pageCount = Math.max(1, Math.ceil(shown.length / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const visibleEvents = shown.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  return {
    filter, setFilter, setPageIndex, pageSize, setPageSize, shown, currentPage, visibleEvents,
  }
}

export function useDeviceEventsJournal(props: DeviceEventsProps, t: TFunction, language: string) {
  const readings = useJournalReads()
  const { events, summary, refresh } = readings
  const state = useActionsState()
  const pagination = useJournalPagination(events)
  return {
    ...props, ...readings, ...state, ...pagination, eligible: (summary?.pending ?? 0) + (summary?.failed ?? 0),
    formatDate: (value?: Date | string | null) => value ? new Date(value).toLocaleString(language) : '—',
    retryPending: retryHandler(props, state, refresh, t), requeueExhausted: requeueHandler(props.canUpdate, state, refresh, t),
  }
}

export type DeviceJournalModel = ReturnType<typeof useDeviceEventsJournal>

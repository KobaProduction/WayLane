import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card'
import { Skeleton } from '@/shared/ui/skeleton'
import { TutorialLink } from '@/shared/ui/tutorial-link'
import { DOCUMENTATION } from '@/shared/config/Project'
import { cn } from '@/shared/lib/utils'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useGetWorkersHealth, type GetWorkersHealthQueryResult } from '@/shared/api/generated'
import { ChevronDown, ChevronRight, Clock, Server, ServerCog } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { normalizeWorkerStatus, workerStatusLabels, workerSummaryStatus, type WorkerStatusVariant } from '../model/worker-health'

const formatResponseTime = (value?: number | null) => {
  if (value == null || !Number.isFinite(value) || value < 0) return '--'
  return `${Math.round(value)} ms`
}

const dotClassMap: Record<WorkerStatusVariant, string> = {
  green: 'bg-emerald-500/80',
  yellow: 'bg-amber-500/80',
  red: 'bg-rose-500/80',
  blank: 'bg-muted-foreground/40',
}

type WorkerHealth = GetWorkersHealthQueryResult
type WorkerEntry = WorkerHealth['scheduler'] | WorkerHealth['node'] | undefined

function workerEntry(entry: WorkerEntry) {
  const status = normalizeWorkerStatus(entry?.status)
  const meta = workerStatusLabels[status]
  return {
    status, meta, response: entry?.response_time_ms, error: entry?.error,
  }
}

function useWorkersHealthData() {
  const result = useGetWorkersHealth({ query: { refetchInterval: 5000, retry: false } })
  // A background failure may leave successful data in the query cache.
  const snapshot = result.isError ? undefined : result.data
  const scheduler = workerEntry(snapshot?.scheduler)
  const node = workerEntry(snapshot?.node)
  return {
    ...result, scheduler, node,
    summaryStatus: workerSummaryStatus(scheduler.status, node.status, result.isError),
    natsDisabled: scheduler.error?.toLowerCase().includes('nats is disabled') ?? false,
  }
}

function WorkersHeader({ model, dir, isCollapsed, toggle }: {
  model: ReturnType<typeof useWorkersHealthData>; dir: string; isCollapsed: boolean; toggle: () => void
}) {
  const { t } = useTranslation()
  const { scheduler, node, summaryStatus } = model
  const summary = workerStatusLabels[summaryStatus]
  return (
    <CardHeader className="p-2">
      <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-2 p-2 text-left sm:items-center">
          <div className="bg-primary/10 rounded-md p-1.5">
            <ServerCog className="text-primary h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className={cn('flex items-center gap-1', dir === 'rtl' && 'justify-end')}>
              <CardTitle className={cn(dir === 'rtl' && 'text-right', 'truncate text-sm font-semibold')}>{t('workersHealth.title', { defaultValue: 'Workers Health' })}</CardTitle>
              <TutorialLink href={DOCUMENTATION} />
            </div>
            <p className="text-muted-foreground truncate text-xs">{t('workersHealth.subtitle', { defaultValue: 'Scheduler status and recent node telemetry' })}</p>
          </div>
        </div>
        <Button
          variant="ghost"
          className="h-auto w-full px-2 py-2 sm:w-auto"
          onClick={() => toggle()}
          aria-label={t('workersHealth.toggle', { defaultValue: 'Toggle details' })}
          aria-expanded={!isCollapsed}
        >
          <div className="text-muted-foreground flex w-full items-center justify-between gap-2 text-xs sm:justify-end">
            <div className="flex items-center gap-2">
              <Badge variant={summary.variant}>{t(`workersHealth.status.${summaryStatus}`, { defaultValue: summary.label })}</Badge>
              <div className="flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" />
                <span dir="ltr">{formatResponseTime(scheduler.response ?? node.response)}</span>
              </div>
            </div>
            {isCollapsed ? <ChevronRight className={cn('h-4 w-4', dir === 'rtl' && 'rotate-180')} /> : <ChevronDown className="h-4 w-4" />}
          </div>
        </Button>
      </div>
    </CardHeader>
  )
}

function WorkerStatusDetail({ label, item, Icon }: {
  label: string; item: ReturnType<typeof workerEntry>; Icon: typeof ServerCog
}) {
  const { t } = useTranslation()
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <Icon className="text-muted-foreground h-3.5 w-3.5" />
        <span className="font-medium">{label}</span>
        <Badge variant={item.meta.variant}>{t(`workersHealth.status.${item.status}`, { defaultValue: item.meta.label })}</Badge>
      </div>
      <div className="text-muted-foreground flex items-center gap-1">
        <Clock className="h-3.5 w-3.5" />
        <span dir="ltr">{formatResponseTime(item.response)}</span>
      </div>
    </div>
    {item.error && <div className="text-muted-foreground px-1 text-xs">{item.error}</div>}
  </>
}

function WorkerStatusDot({ variant, label }: { variant: WorkerStatusVariant; label: string }) {
  return <div className="flex items-center gap-1">
    <span className={cn('h-2 w-2 rounded-full', dotClassMap[variant])} />
    <span className="text-muted-foreground">{label}</span>
  </div>
}

function WorkerHealthDetails({ model, collapsed }: { model: ReturnType<typeof useWorkersHealthData>; collapsed: boolean }) {
  const { t } = useTranslation()
  const schedulerLabel = t('workersHealth.scheduler', { defaultValue: 'Scheduler' })
  const nodeLabel = t('workersHealth.node', { defaultValue: 'Node telemetry' })
  if (model.isLoading) return <div className="space-y-2">
    <Skeleton className="h-8 w-full" />
    {!collapsed && <Skeleton className="h-8 w-full" />}
  </div>
  if (model.isError) return <div className="border-destructive/30 bg-destructive/10 text-destructive flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-xs">
    <p role="alert">{t('workersHealth.error', { defaultValue: 'Unable to load worker health.' })}</p>
    <Button size="sm" variant="outline" type="button" disabled={model.isFetching} onClick={() => void model.refetch()}>
      {t('workersHealth.retry', { defaultValue: 'Retry' })}
    </Button>
  </div>
  return <div className="space-y-2">
    {collapsed ? <div className="bg-muted/30 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <WorkerStatusDot variant={model.scheduler.meta.variant} label={schedulerLabel} />
        <WorkerStatusDot variant={model.node.meta.variant} label={nodeLabel} />
      </div>
    </div> : <div className="space-y-2">
      <WorkerStatusDetail label={schedulerLabel} item={model.scheduler} Icon={ServerCog} />
      <WorkerStatusDetail label={nodeLabel} item={model.node} Icon={Server} />
    </div>}
  </div>
}

export default function WorkersHealthCard() {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const [isCollapsed, setIsCollapsed] = useState(true)
  const model = useWorkersHealthData()
  return (
    <Card className="bg-card/80 border" dir={dir}>
      <WorkersHeader model={model} dir={dir} isCollapsed={isCollapsed} toggle={() => setIsCollapsed(prev => !prev)} />
      <CardContent className="space-y-3 px-4">
        <WorkerHealthDetails model={model} collapsed={isCollapsed} />
        {model.natsDisabled && (
          <div className={cn('rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700', 'dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200')}>
            {t('workersHealth.natsDisabled', { defaultValue: 'NATS is disabled. Scheduler health checks are unavailable.' })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

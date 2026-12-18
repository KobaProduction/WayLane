type WorkerStatusVariant = 'green' | 'yellow' | 'red' | 'blank'

export const workerStatusLabels = {
  healthy: { label: 'Healthy', variant: 'green' },
  running: { label: 'Running', variant: 'green' },
  available: { label: 'Available', variant: 'green' },
  degraded: { label: 'Degraded', variant: 'yellow' },
  warning: { label: 'Warning', variant: 'yellow' },
  unavailable: { label: 'Unavailable', variant: 'red' },
  error: { label: 'Error', variant: 'red' },
  down: { label: 'Down', variant: 'red' },
  disabled: { label: 'Disabled', variant: 'blank' },
  partial: { label: 'Partly active', variant: 'yellow' },
  unknown: { label: 'Unknown', variant: 'blank' },
} as const satisfies Record<string, { label: string; variant: WorkerStatusVariant }>

type WorkerStatus = keyof typeof workerStatusLabels
const workerStatusNames = new Set(Object.keys(workerStatusLabels))
export type { WorkerStatusVariant }

export function normalizeWorkerStatus(raw: string | null | undefined): WorkerStatus {
  const name = raw?.trim().toLowerCase() ?? ''
  if (name === 'ok') return 'healthy'
  return workerStatusNames.has(name) ? name as WorkerStatus : 'unknown'
}

export function workerSummaryStatus(scheduler: WorkerStatus, node: WorkerStatus, readFailed: boolean): WorkerStatus {
  const statuses = [scheduler, node]
  if (readFailed || statuses.includes('unavailable')) return 'unavailable'
  if (statuses.includes('error') || statuses.includes('down')) return 'error'
  if (statuses.includes('degraded') || statuses.includes('warning')) return 'degraded'
  if (statuses.includes('unknown')) return 'unknown'
  if (statuses.every(status => status === 'disabled')) return 'disabled'
  if (statuses.includes('disabled') || statuses.includes('partial')) return 'partial'
  return 'healthy'
}

import {
  archiveAnalyticsApi, boundedHistoryRange, historyQuery, matrixQuery, type ArchiveDatasetRequest,
  type DeviceStatistics, type ArchiveHistory, type ArchiveMatrix, type ArchiveTrafficSeries,
} from '@/entities/usage-analytics'

export const EMPTY_SERIES: ArchiveTrafficSeries = { rows: [], series: [], truncated: false }
type ArchiveTab = 'subscriptions' | 'nodes' | 'devices'
type AnalyticsRequest = ArchiveDatasetRequest & { tab: string }
type AnalyticsResult = { matrix?: ArchiveMatrix; trafficSeries?: ArchiveTrafficSeries; history?: ArchiveHistory; devices?: DeviceStatistics }

export function isArchiveTab(tab: string): tab is ArchiveTab {
  return tab === 'nodes' || tab === 'subscriptions' || tab === 'devices'
}

async function fetchTrafficMatrix(params: AnalyticsRequest, signal: AbortSignal): Promise<AnalyticsResult> {
  const query = matrixQuery(params)
  const series = boundedHistoryRange(new URLSearchParams(query), params.span, params.period)
  const focused = Boolean(params.nodeId) !== Boolean(params.subscriptionUuid)
  const [matrix, trafficSeries] = await Promise.all([
    archiveAnalyticsApi.matrix(query, signal),
    series && focused ? archiveAnalyticsApi.series(series, signal) : Promise.resolve(EMPTY_SERIES),
  ])
  return { matrix, trafficSeries }
}

async function fetchHistory(params: AnalyticsRequest, signal: AbortSignal): Promise<AnalyticsResult> {
  const query = historyQuery(params)
  return query ? { history: await archiveAnalyticsApi.history(query, signal) } : {}
}

export async function fetchAnalyticsTab(params: AnalyticsRequest, signal: AbortSignal): Promise<AnalyticsResult> {
  if (params.tab === 'devices') return { devices: await archiveAnalyticsApi.devices(params.range, signal) }
  if (params.tab === 'subscriptions') return fetchTrafficMatrix(params, signal)
  if (params.tab === 'nodes') return fetchHistory(params, signal)
  return {}
}

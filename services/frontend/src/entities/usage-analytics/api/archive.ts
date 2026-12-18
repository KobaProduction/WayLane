import { $fetch } from '@/shared/api/http'
import type { ArchiveCatalog, ArchiveHistory, ArchiveMatrix, ArchiveTrafficSeries, DeviceStatistics } from '../model/archive-types'

const base = '/api/business-analytics'
export const archiveAnalyticsApi = {
  catalog: (signal: AbortSignal) => $fetch<ArchiveCatalog>(base + '/catalog', { signal }),
  devices: (query: URLSearchParams, signal: AbortSignal) => $fetch<DeviceStatistics>(base + '/devices?' + query, { signal }),
  matrix: (query: URLSearchParams, signal: AbortSignal) => $fetch<ArchiveMatrix>(base + '/matrix?' + query, { signal }),
  series: (query: URLSearchParams, signal: AbortSignal) => $fetch<ArchiveTrafficSeries>(base + '/traffic-series?' + query, { signal }),
  history: (query: URLSearchParams, signal: AbortSignal) => $fetch<ArchiveHistory>(base + '/nodes?' + query, { signal }),
}

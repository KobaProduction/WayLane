type ResourceReading = {
  machine_metrics_received_at?: string | null
  cpu_logical_count?: number | null
  memory_total_bytes?: number | null
  memory_available_bytes?: number | null
}

function measuredInteger(value: number | null | undefined, minimum: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum ? value : null
}

function receiptTime(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : null
}

/** A machine report is one point-in-time snapshot, never CPU load or RAM history. */
export function nodeResourceSnapshot(reading: ResourceReading) {
  const memoryTotal = measuredInteger(reading.memory_total_bytes, 1)
  const memoryAvailable = measuredInteger(reading.memory_available_bytes, 0)
  return {
    cpuCores: measuredInteger(reading.cpu_logical_count, 1),
    memoryTotal,
    memoryAvailable: memoryAvailable !== null && memoryTotal !== null && memoryAvailable <= memoryTotal
      ? memoryAvailable : null,
    receivedAt: receiptTime(reading.machine_metrics_received_at),
  }
}

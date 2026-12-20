export type CoreEvent = { time: string; level: string; event: string }

export function groupCoreEvents(events: readonly CoreEvent[]) {
  const rows: (CoreEvent & { count: number })[] = []
  for (const event of events) {
    const last = rows[rows.length - 1]
    if (last && last.time === event.time && last.level === event.level && last.event === event.event) {
      last.count++
    } else {
      rows.push({ ...event, count: 1 })
    }
  }
  return rows
}

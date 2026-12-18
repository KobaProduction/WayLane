import { classifyRouteHash } from '@/shared/lib/browser-diagnostics'
import { getErrorStatus } from '@/shared/lib/error-utils'

/** Public support text: no raw error, stack, bearer, URL, or user/resource identifiers. */
export function routeSupportReport(error: unknown, routeHash: string, now = new Date()): string {
  const status = getErrorStatus(error)
  return [
    'WayLane browser error',
    'Time: ' + now.toISOString(),
    'Route: ' + classifyRouteHash(routeHash),
    'Status: ' + (status ?? 'unknown'),
  ].join('\n')
}

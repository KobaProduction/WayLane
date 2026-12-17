import type { Profile } from '@waylane/xray-config-kit'
import type { CoreEditorModelIssue } from './core-editor-adapters'

export type ValidationListItem = CoreEditorModelIssue

export function validationListItemPath(item: ValidationListItem): string {
  const p = item.issue.path
  return typeof p === 'string' ? p : ''
}

function formatRoutingRulePath(path: string, parts: string[], profile: Profile): string {
  const ruleIndex = Number(parts[3])
  if (!Number.isInteger(ruleIndex) || ruleIndex < 0) return path
  const rule = profile.routing?.rules?.[ruleIndex] as Record<string, unknown> | undefined
  if (!rule) return path
  const label = String(rule.tag ?? rule.outboundTag ?? rule.balancerTag ?? '').trim() || `#${ruleIndex + 1}`
  return ['/', parts[1], parts[2], label, ...parts.slice(4)].join('/').replace('//', '/')
}

function formatStreamPath(path: string, parts: string[], profile: Profile): string {
  const collection = parts[1]
  if (collection !== 'inbounds' && collection !== 'outbounds') return path
  const rawIndex = Number(parts[2])
  if (!Number.isInteger(rawIndex) || rawIndex < 1) return path
  const tag = profile[collection]?.[rawIndex - 1]?.tag
  const label = String(tag ?? '').trim() || `#${rawIndex}`
  return ['/', collection, label, ...parts.slice(3)].join('/').replace('//', '/')
}

export function formatXrayProfilePath(path: string, profile: Profile | null | undefined): string {
  if (!profile || !path.startsWith('/')) return path
  const parts = path.split('/')
  if (parts.length < 3) return path
  return parts[1] === 'routing' && parts[2] === 'rules'
    ? formatRoutingRulePath(path, parts, profile)
    : formatStreamPath(path, parts, profile)
}

/** Same semantics as the “Validation errors” list (not warnings / info-only). */
export function filterValidationListBlockingErrors(items: readonly ValidationListItem[]): ValidationListItem[] {
  return items.filter(i => {
    if (i.source === 'core-kit') return i.issue.severity !== 'warning' && i.issue.severity !== 'info'
    if (i.source === 'xray') return i.issue.severity !== 'warning' && i.issue.severity !== 'info'
    return true
  })
}

export function formatValidationListItemLine(row: ValidationListItem): string {
  if (row.source === 'core-kit') return `${row.issue.path}: ${row.issue.message}`
  if (row.source === 'xray') {
    const code = row.issue.code ? ` [${row.issue.code}]` : ''
    return `${row.issue.path}: ${row.issue.message}${code}`
  }
  return `${row.issue.path}: ${row.issue.message}`
}

export function formatValidationListItemsToastLines(items: ValidationListItem[], limit = 8): string {
  return items.slice(0, limit).map(formatValidationListItemLine).join('\n')
}

/** Keep only issues under a JSON-pointer prefix (e.g. `/inbounds/3` for the third inbound; kit paths are 1-based). */
export function filterValidationListItemsByPathPrefix(items: readonly ValidationListItem[], prefix: string | undefined): ValidationListItem[] {
  if (prefix == null || prefix.trim() === '') return [...items]
  const base = prefix.replace(/\/$/, '')
  return items.filter(item => {
    const p = validationListItemPath(item)
    if (p === '') return false
    return p === base || p.startsWith(`${base}/`)
  })
}


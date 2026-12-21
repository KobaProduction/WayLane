import type { ValidationListItem } from './validation-items'
import type { XrayCoreSection } from '../model/core-editor-store'

export type ValidationSection = XrayCoreSection | 'other'

/** Keep unknown paths visible without guessing which form owns them. */
export function validationSection(path: string): ValidationSection {
  const root = path.split('/')[1]
  switch (root) {
    case 'inbounds': return 'inbounds'
    case 'outbounds': return /^\/outbounds\/\d+\/(?:proxySettings|streamSettings\/sockopt\/dialerProxy)(?:\/|$)/.test(path) ? 'chains' : 'outbounds'
    case 'chains': return 'chains'
    case 'routing': return path === '/routing/balancers' || path.startsWith('/routing/balancers/') ? 'balancers' : 'routing'
    case 'dns': return 'dns'
    case 'api': return 'api'
    case 'raw': return 'advanced'
    default: return 'other'
  }
}

/** Xray kit uses one-based detour indices, but zero-based nested arrays. */
export function validationRowPrefix(collection: 'inbounds' | 'outbounds' | 'routing/rules' | 'routing/balancers' | 'dns/servers', index: number): string {
  return `/${collection}/${index + (collection === 'inbounds' || collection === 'outbounds' ? 1 : 0)}`
}

export function groupValidationIssues(items: readonly ValidationListItem[]) {
  const groups = new Map<ValidationSection, ValidationListItem[]>()
  for (const item of items) {
    const section = validationSection(item.issue.path)
    const group = groups.get(section) ?? []
    group.push(item)
    groups.set(section, group)
  }
  return groups
}

import type { CoreKind } from '@waylane/core-kit'
import type { ValidationListItem } from '../components/shared/validation-summary'
import type { WgCoreSection, XrayCoreSection } from '../state/core-editor-store'

export type ValidationSection = XrayCoreSection | WgCoreSection | 'other'

/** Keep unknown paths visible without guessing which form owns them. */
export function validationSection(kind: CoreKind, path: string): ValidationSection {
  const root = path.split('/')[1]
  if (kind === 'wg') {
    return ['interface_name', 'interfaceName', 'private_key', 'privateKey', 'public_key', 'publicKey', 'pre_shared_key', 'preSharedKey', 'listen_port', 'listenPort', 'address', 'mtu', 'engine', 'amnezia'].includes(root) ? 'interface' : 'other'
  }
  switch (root) {
    case 'inbounds': return 'inbounds'
    case 'outbounds': return 'outbounds'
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

export function groupValidationIssues(kind: CoreKind, items: readonly ValidationListItem[]) {
  const groups = new Map<ValidationSection, ValidationListItem[]>()
  for (const item of items) {
    const section = validationSection(kind, item.issue.path)
    const group = groups.get(section) ?? []
    group.push(item)
    groups.set(section, group)
  }
  return groups
}

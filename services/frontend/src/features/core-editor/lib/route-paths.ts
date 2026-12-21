import type { EntryRemoval } from './blaze-document-draft'
import { egressLabels } from './egress-sections'
import type { NamedPath, NativeGroup } from '../model/blaze/runtime-snapshots'

export type RoutePath = NamedPath | NativeGroup

export function pathRowId(path: RoutePath) {
  return JSON.stringify(['section' in path ? path.section : 'inline', path.name])
}

export function pathRemovalBlockers(row: RoutePath, inline: (group: NativeGroup) => string[], disabled: string) {
  if (!('section' in row)) return inline(row)
  if (!row.editable) return [row.name + ' · ' + disabled]
  return row.used_by.map(ref => row.name + ' → ' + ref)
}

export function pathRemoval(path: RoutePath): EntryRemoval {
  if ('section' in path) return { operation: 'path_remove', section: path.section, name: path.name, create: false }
  return { operation: 'native_entry_remove', kind: 'group', name: path.name }
}

export function describePath(path: RoutePath, probeLabel: string) {
  if (!('section' in path)) {
    const labels = egressLabels(path)
    return { name: path.name, members: labels.length ? labels : path.members, strategy: path.strategy, fallback: path.default ?? undefined }
  }
  return {
    name: path.name, members: path.members ?? [], usedBy: path.used_by, probe: path.probe ?? undefined,
    strategy: path.section === 'probes' ? probeLabel : path.strategy, fallback: path.default ?? undefined,
  }
}

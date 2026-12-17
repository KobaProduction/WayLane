import { useLayoutEffect, useRef } from 'react'
import { useSearchParams } from 'react-router'
import { CORE_EDITOR_ADAPTERS } from '../lib/core-editor-adapters'
import { useCoreEditorStore } from './core-editor-store'
import type { WgCoreSection, XrayCoreSection } from './core-editor-sections'

type ActiveEditorTab = XrayCoreSection | WgCoreSection
type EditorKind = ReturnType<typeof useCoreEditorStore.getState>['kind']
type TrackedEditorTab = { requested: string; scope: string }
type SetTabSearch = ReturnType<typeof useSearchParams>[1]

function writeEditorTab(setSearch: SetTabSearch, section: ActiveEditorTab): void {
  setSearch(previous => {
    const next = new URLSearchParams(previous)
    if (section === 'inbounds') next.delete('tab')
    else next.set('tab', section)
    return next
  }, { replace: true })
}

function syncEditorTab(
  last: { current: TrackedEditorTab | null }, requested: string, kind: EditorKind,
  section: ActiveEditorTab, canReadAssignments: boolean, setSearch: SetTabSearch,
): void {
  const scope = kind + ':' + canReadAssignments
  const allowed = (id: string) => CORE_EDITOR_ADAPTERS[kind].sections.some(item => item.id === id) &&
    (id !== 'assignments' || canReadAssignments)
  if (last.current?.requested !== requested || last.current?.scope !== scope) {
    const next = allowed(requested) ? requested as ActiveEditorTab : 'inbounds'
    last.current = { requested, scope }
    if (section !== next) useCoreEditorStore.getState().setActiveSection(next)
    return
  }
  if (requested === section || !allowed(section)) return
  last.current = { requested: section, scope }
  writeEditorTab(setSearch, section)
}

export function useEditorTabUrl(canReadAssignments: boolean) {
  const [search, setSearch] = useSearchParams()
  const requested = search.get('tab') || 'inbounds'
  const kind = useCoreEditorStore(s => s.kind)
  const hydrated = useCoreEditorStore(s => s.hydrated)
  const activeSection = useCoreEditorStore(s => s.activeSection)
  const rawPending = useCoreEditorStore(s => s.monacoDirty || s.rawSectionPending)
  const last = useRef<TrackedEditorTab | null>(null)
  useLayoutEffect(() => {
    if (!hydrated || rawPending) return
    syncEditorTab(last, requested, kind, activeSection, canReadAssignments, setSearch)
  }, [activeSection, canReadAssignments, hydrated, kind, rawPending, requested, setSearch])
  return activeSection
}

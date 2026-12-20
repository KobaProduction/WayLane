import { useLayoutEffect, useRef } from 'react'
import { useSearchParams } from 'react-router'
import { CORE_EDITOR_ADAPTERS } from '../lib/core-editor-adapters'
import { selectRawEditPending, useCoreEditorStore } from './core-editor-store'
import type { XrayCoreSection } from './core-editor-sections'

type ActiveEditorTab = XrayCoreSection
type TrackedEditorTab = { requested: string; canReadAssignments: boolean }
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
  last: { current: TrackedEditorTab | null }, requested: string,
  section: ActiveEditorTab, canReadAssignments: boolean, setSearch: SetTabSearch,
): void {
  const allowed = (id: string) => CORE_EDITOR_ADAPTERS.xray.sections.some(item => item.id === id) &&
    (id !== 'assignments' || canReadAssignments)
  if (last.current?.requested !== requested || last.current?.canReadAssignments !== canReadAssignments) {
    const next = allowed(requested) ? requested as ActiveEditorTab : 'inbounds'
    last.current = { requested, canReadAssignments }
    if (section !== next) useCoreEditorStore.getState().setActiveSection(next)
    return
  }
  if (requested === section || !allowed(section)) return
  last.current = { requested: section, canReadAssignments }
  writeEditorTab(setSearch, section)
}

export function useEditorTabUrl(canReadAssignments: boolean) {
  const [search, setSearch] = useSearchParams()
  const requested = search.get('tab') || 'inbounds'
  const hydrated = useCoreEditorStore(s => s.hydrated)
  const activeSection = useCoreEditorStore(s => s.activeSection)
  const rawPending = useCoreEditorStore(selectRawEditPending)
  const last = useRef<TrackedEditorTab | null>(null)
  useLayoutEffect(() => {
    if (!hydrated || rawPending) return
    syncEditorTab(last, requested, activeSection, canReadAssignments, setSearch)
  }, [activeSection, canReadAssignments, hydrated, rawPending, requested, setSearch])
  return activeSection
}

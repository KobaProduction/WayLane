import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { jsonSession, useJsonMode, type JsonBinding } from '../../model/use-json-mode'
import { JsonModePanel } from '../shared/json-mode-panel'
import { EditorHistory } from './editor-history'
import { HostVisibilityCheckbox, useHostVisibility } from './configuration-options'
import { StickySaveBar } from './sticky-save-bar'
import { CoreDocumentHeader } from './core-document-header'
import { EditorSectionHeader } from './editor-section-header'
import { CoreSectionTabs } from './core-section-sidebar'
import { CoreEditorViewSwitch } from './core-editor-view-switch'
import { PersistValidationContext } from '../shared/persist-validation-context'
import { CoreValidationOverview, type ValidationListItem } from '../shared/validation-summary'
import { guardSectionNavigation, usePublishEditorCommands, type EditorNavigation } from '../../model/editor-commands'
import { SectionActions } from './section-actions'
import { useCallback, useState, useEffect, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { CoreEditorSession } from '../../lib/core-editor-session'
import { getCoreEditorAdapter } from '../../lib/core-editor-adapters'
import { shouldBlockCoreEditorTransition } from '../../model/core-document-identity'

type PanelId = Exclude<EditorNavigation['active'], 'advanced'>
type OptionalPanel = 'api' | 'bindings' | 'assignments'
export type EditorPanels = Record<Exclude<PanelId, OptionalPanel>, ReactNode> & Partial<Record<OptionalPanel, ReactNode>>

export interface CoreEditorWorkspaceProps {
  nameField: Omit<ComponentProps<typeof CoreDocumentHeader>, 'name' | 'back'>
  navigation: EditorNavigation
  session: CoreEditorSession
  panels: EditorPanels | null
  feedback?: ReactNode
  busy?: boolean
  json?: JsonBinding
  assignments?: ReactNode
  validation?: readonly ValidationListItem[]
}

export type DocumentSourceProps = {
  documentId: string
  children: (binding: CoreEditorWorkspaceProps) => ReactNode
}

function AssignmentPanel({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(false)
  useEffect(() => { if (active) setVisited(true) }, [active])
  return active || visited ? <div hidden={!active}>{children}</div> : null
}

function usePreviousSection(active: EditorNavigation['active'], sections: readonly { id: EditorNavigation['active'] }[]) {
  const previous = useRef<EditorNavigation['active']>('inbounds')
  useEffect(() => {
    if (active !== 'advanced') previous.current = active
  }, [active])
  return sections.find(item => item.id === previous.current)?.id ?? 'inbounds'
}

function useWorkspaceNavigation(navigation: EditorNavigation, original: CoreEditorSession, json: JsonBinding | undefined, hasAssignments: boolean) {
  const adapter = getCoreEditorAdapter(original.engine)
  const sections = adapter.sections.filter(item => item.id !== 'assignments' || hasAssignments)
  const section = sections.find(item => item.id === navigation.active) ?? sections[0]
  const jsonActive = navigation.active === 'advanced'
  const returnTab = usePreviousSection(navigation.active, sections)
  const mode = useJsonMode(jsonActive ? json : undefined, original, () => navigation.select(returnTab))
  const session = jsonSession(original, mode, json)
  const navigationDirty = session.navigationDirty ?? session.dirty
  const saving = session.saving || session.isSaving?.() === true
  const sectionNavigation = guardSectionNavigation(navigation, mode)
  usePublishEditorCommands(sectionNavigation, sections, session)
  return { section, sections, jsonActive, mode, session, navigationDirty, saving, sectionNavigation }
}

function useDocumentBlocker(session: CoreEditorSession, navigationDirty: boolean) {
  // A validated JSON edit can navigate in the same commit, before the router replaces its blocker.
  const current = useRef({ session, navigationDirty })
  useLayoutEffect(() => { current.current = { session, navigationDirty } }, [session, navigationDirty])
  return useBlocker(({ currentLocation, nextLocation }) => {
    const { session, navigationDirty } = current.current
    return shouldBlockCoreEditorTransition(currentLocation, nextLocation, {
      navigationDirty,
      saving: session.saving || session.isSaving?.() === true,
      blockInDocumentNavigation: session.blockInDocumentNavigation,
    })
  })
}

function ActivePanel({ id, panels, busy }: Pick<CoreEditorWorkspaceProps, 'panels' | 'busy'> & { id: EditorNavigation['active'] }) {
  if (!panels || id === 'advanced') return null
  return <div key={id} className="space-y-4" inert={busy || undefined} aria-busy={busy}>{panels[id]}</div>
}

export function CoreEditorWorkspace({
  nameField, navigation, panels, feedback, busy, session: original, assignments, validation = [], json,
}: CoreEditorWorkspaceProps) {
  const { t } = useTranslation()
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null)
  const visibility = useHostVisibility()
  const hasAssignments = Boolean(assignments || visibility)
  const { section, sections, jsonActive, mode, session, navigationDirty, saving, sectionNavigation } =
    useWorkspaceNavigation(navigation, original, json, hasAssignments)
  const blocker = useDocumentBlocker(session, navigationDirty)

  useBeforeUnload(useCallback(event => {
    if (navigationDirty || session.saving || session.isSaving?.() === true) {
      event.preventDefault()
      event.returnValue = ''
    }
  }, [navigationDirty, session.saving, session.isSaving]))

  const footer = <StickySaveBar
    dirty={session.dirty}
    canSave={session.canSave}
    saveLabel={session.documentId === null ? t('create') : undefined}
    onSave={session.onSave}
    onDiscard={session.onDiscard}
    onCancel={session.onCancel}
    saving={saving}
  />

  return <PersistValidationContext.Provider value={validation}>
    <div className="flex min-h-0 flex-1 flex-col" inert={saving || undefined} aria-busy={saving}
      data-core-engine={session.engine}
      data-core-document-id={session.documentId ?? undefined}
      data-core-document-revision={session.revision ?? undefined}
      data-core-document-name={session.name}>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 pb-2 md:pt-6 md:pb-0">
        <div className="min-w-0 flex-[1_1_17rem]"><CoreDocumentHeader {...nameField} name={session.name} back={session.onCancel} /></div>
        <EditorHistory session={session} />
        <CoreEditorViewSwitch json={jsonActive} disabled={navigation.blocked || mode.busy}
          onChange={next => next ? navigation.select('advanced') : void mode.apply('form')} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className={jsonActive ? 'hidden' : 'flex flex-wrap items-center gap-x-3'}>
          <div className="min-w-0 flex-[1_1_10rem]"><EditorSectionHeader section={section} /></div>
          <div className="me-4 ms-auto empty:hidden" ref={setActionSlot} />
        </div>
        {!jsonActive && <CoreSectionTabs {...sectionNavigation} sections={sections} />}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4">
          <SectionActions.Provider value={actionSlot}>
            {validation.length > 0 && <CoreValidationOverview items={validation} navigation={sectionNavigation} />}
            {feedback}
            <ActivePanel id={section.id} panels={panels} busy={busy} />
            {jsonActive && json && <JsonModePanel binding={json} mode={mode} />}
            {hasAssignments && <AssignmentPanel active={section.id === 'assignments'}>
              <HostVisibilityCheckbox />
              {assignments}
            </AssignmentPanel>}
          </SectionActions.Provider>
        </div>
      </div>
      {footer}
    </div>
    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={open => {
      if (!open && blocker.state === 'blocked') blocker.reset()
    }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(saving ? 'coreEditor.session.savingTitle' : 'coreEditor.discardTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t(saving ? 'coreEditor.session.savingDescription' : 'coreEditor.discardDesc')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('coreEditor.session.stay')}</AlertDialogCancel>
          {!saving && <AlertDialogAction variant="destructive" onClick={event => {
            event.preventDefault()
            if (blocker.state === 'blocked') blocker.proceed()
          }}>{t('coreEditor.leave')}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </PersistValidationContext.Provider>
}

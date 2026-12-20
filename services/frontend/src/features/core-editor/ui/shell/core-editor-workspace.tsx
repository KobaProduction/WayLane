import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { EditorHistory } from './editor-history'
import { HostVisibilityCheckbox } from './configuration-options'
import { StickySaveBar } from './sticky-save-bar'
import { CoreDocumentHeader } from './core-document-header'
import { EditorSectionHeader } from './editor-section-header'
import { CoreSectionTabs } from './core-section-sidebar'
import { CoreKeyTools } from './core-key-tools'
import { PersistValidationContext } from '../shared/persist-validation-context'
import { CoreValidationOverview, type ValidationListItem } from '../shared/validation-summary'
import { usePublishEditorCommands, type EditorNavigation } from '../../model/editor-commands'
import { SectionActions } from './section-actions'
import { useCallback, useState, useEffect, type ComponentProps, type ReactNode } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { CoreEditorSession } from '../../lib/core-editor-session'
import { getCoreEditorAdapter } from '../../lib/core-editor-adapters'
import { shouldBlockCoreEditorTransition } from '../../model/core-document-identity'

export interface CoreEditorWorkspaceProps {
  nameField: Omit<ComponentProps<typeof CoreDocumentHeader>, 'name' | 'back'>
  navigation: EditorNavigation
  session: CoreEditorSession
  main: ReactNode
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

export function CoreEditorWorkspace({
  nameField, navigation, main, session, assignments, validation = [],
}: CoreEditorWorkspaceProps) {
  const { t } = useTranslation()
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null)
  const adapter = getCoreEditorAdapter(session.engine)
  const { capabilities } = adapter
  const sections = adapter.sections.filter(item => item.id !== 'assignments' || !!assignments)
  const section = sections.find(item => item.id === navigation.active) ?? sections[0]
  usePublishEditorCommands(navigation, sections, session)
  const navigationDirty = session.navigationDirty ?? session.dirty
  const saving = session.saving || session.isSaving?.() === true
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    shouldBlockCoreEditorTransition(currentLocation, nextLocation, {
      navigationDirty,
      saving: session.saving || session.isSaving?.() === true,
      blockInDocumentNavigation: session.blockInDocumentNavigation,
    }),
  )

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
        <HostVisibilityCheckbox />
        <CoreKeyTools />
        <EditorHistory session={session} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-3">
          <div className="min-w-0 flex-[1_1_10rem]"><EditorSectionHeader section={section} engine={session.engine} /></div>
          <div className="me-4 ms-auto empty:hidden" ref={setActionSlot} />
        </div>
        <CoreSectionTabs {...navigation} sections={sections} fragments={capabilities.advancedMode === 'guarded-document-and-fragments'} />
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4">
          <SectionActions.Provider value={actionSlot}>
            {validation.length > 0 && <CoreValidationOverview items={validation} />}
            {main}
            {assignments && <AssignmentPanel active={section.id === 'assignments'}>{assignments}</AssignmentPanel>}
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

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { EditorHistory } from './editor-history'
import { StickySaveBar } from './sticky-save-bar'
import { cn } from '@/shared/lib/utils'
import { SectionActions } from './section-actions'
import { useCallback, useState, type ReactNode } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { CoreEditorSession } from '../../lib/core-editor-session'
import { getCoreEditorAdapter } from '../../lib/core-editor-adapters'
import { shouldBlockCoreEditorTransition } from '../../model/core-document-identity'

export interface CoreEditorWorkspaceProps {
  header: ReactNode
  sectionHeader?: ReactNode
  tabs: ReactNode
  main: ReactNode
  session: CoreEditorSession
  idleFooter?: ReactNode
  className?: string
}

/** One editor workspace for every engine adapter: shared layout, save controls and navigation protection. */
export function CoreEditorWorkspace({
  header, sectionHeader, tabs, main, session, idleFooter, className,
}: CoreEditorWorkspaceProps) {
  const { t } = useTranslation()
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null)
  const capabilities = getCoreEditorAdapter(session.engine).capabilities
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

  const footer = !session.dirty && idleFooter
    ? idleFooter
    : <StickySaveBar
      dirty={session.dirty}
      canSave={session.canSave}
      saveLabel={session.saveLabel}
      onSave={session.onSave}
      onDiscard={session.onDiscard}
      onCancel={session.onCancel}
      saving={saving}
      showRestart={capabilities.nodeRestart && session.showRestart}
      restartNodes={session.restartNodes ?? false}
      onRestartChange={session.onRestartChange ?? (() => {})}
    />

  return <>
    <div className={cn('flex min-h-0 flex-1 flex-col gap-0', className)}
      data-core-engine={session.engine}
      data-core-document-id={session.documentId ?? undefined}
      data-core-document-revision={session.revision ?? undefined}
      data-core-document-name={session.name}>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 pb-2 md:pt-6 md:pb-0">
        <div className="min-w-0 flex-[1_1_17rem]">{header}</div>
        <EditorHistory session={session} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-3">
          <div className="min-w-0 flex-[1_1_10rem]">{sectionHeader}</div>
          <div className="me-4 ms-auto empty:hidden" ref={setActionSlot} />
        </div>
        {tabs}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4">
          <SectionActions.Provider value={capabilities.sectionActionSlot && !saving ? actionSlot : null}>
            {main}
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
  </>
}

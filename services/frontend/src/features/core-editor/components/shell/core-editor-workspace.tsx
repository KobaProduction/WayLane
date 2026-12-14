import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { StickySaveBar } from '@/features/core-editor/components/shell/sticky-save-bar'
import { cn } from '@/lib/utils'
import { useCallback, type ReactNode } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { CoreEditorSession } from '@/features/core-editor/kit/core-editor-session'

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
  const navigationDirty = session.navigationDirty ?? session.dirty
  const saving = session.saving || session.isSaving?.() === true
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const sameDocument = currentLocation.pathname === nextLocation.pathname &&
      new URLSearchParams(currentLocation.search).get('engine') ===
      new URLSearchParams(nextLocation.search).get('engine')
    return (navigationDirty || saving) &&
      (!sameDocument || saving || (session.blockInDocumentNavigation !== false &&
        currentLocation.search !== nextLocation.search))
  })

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
      showRestart={session.showRestart}
      restartNodes={session.restartNodes ?? false}
      onRestartChange={session.onRestartChange ?? (() => {})}
    />

  return <>
    <div className={cn('flex min-h-0 flex-1 flex-col gap-0', className)}
      data-core-engine={session.engine}
      data-core-document-id={session.documentId ?? undefined}
      data-core-document-revision={session.revision ?? undefined}
      data-core-document-name={session.name}>
      <div className="px-4 pt-3 pb-2 md:pt-6 md:pb-0">{header}</div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {sectionHeader}
        {tabs}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4">{main}</div>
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

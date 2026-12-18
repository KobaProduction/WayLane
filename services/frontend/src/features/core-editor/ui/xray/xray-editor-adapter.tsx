import { useLayoutEffect, useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { getCoreEditorAdapter } from '../../lib/core-editor-adapters'
import { ArrowLeft } from 'lucide-react'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { cn } from '@/shared/lib/utils'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Alert, AlertDescription, AlertTitle } from '@/shared/ui/alert'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import PageHeader from '@/shared/ui/page-header'
import { useXrayEditorDocument } from '../../model/use-xray-editor-document'
import { useEditorTabUrl } from '../../model/use-editor-tab-url'
import type { SectionHeaderAddPulse } from '../../model/use-section-header-add-pulse'
import type { WgCoreSection, XrayCoreSection } from '../../model/core-editor-sections'
import { CoreEditorWorkspace } from '../shell/core-editor-workspace'
import { CoreSectionTabs } from '../shell/core-section-sidebar'
import { PersistValidationContext } from '../shared/persist-validation-context'
import { CoreValidationOverview } from '../shared/validation-summary'
import { WireGuardCoreForm } from '../wg/wireguard-form'
import { CoreEditorLoadingSkeleton } from './core-editor-loading-skeleton'
import { XrayAdvancedSection } from './xray-advanced-section'
import { XrayAssignments } from './xray-assignments'
import { XrayCoreEditor } from './xray-core-editor'

type EditorDocument = ReturnType<typeof useXrayEditorDocument>
type KeyTranslator = ReturnType<typeof useTranslation>['t']
type EditorTab = XrayCoreSection | WgCoreSection
type HeaderConfig = { title: string; description: string; buttonText?: string }

const WIREGUARD_HEADERS: Partial<Record<WgCoreSection, HeaderConfig>> = {
    inbounds: {
      title: 'coreEditor.section.inbounds',
      description: 'coreEditor.sectionDesc.wgInterface',
    },
    advanced: {
      title: 'coreEditor.section.advanced',
      description: 'coreEditor.sectionDesc.advanced',
    },
  }
const XRAY_HEADERS: Partial<Record<XrayCoreSection, HeaderConfig>> = {
    inbounds: {
      title: 'coreEditor.section.inbounds',
      description: 'coreEditor.sectionDesc.inbounds',
      buttonText: 'coreEditor.inbound.add',
    },
    outbounds: {
      title: 'coreEditor.section.outbounds',
      description: 'coreEditor.sectionDesc.outbounds',
      buttonText: 'coreEditor.outbound.add',
    },
    routing: {
      title: 'coreEditor.section.routing',
      description: 'coreEditor.sectionDesc.routing',
      buttonText: 'coreEditor.routing.addRule',
    },
    balancers: {
      title: 'coreEditor.section.balancers',
      description: 'coreEditor.sectionDesc.balancers',
      buttonText: 'coreEditor.balancer.add',
    },
    dns: {
      title: 'coreEditor.section.dns',
      description: 'coreEditor.sectionDesc.dns',
    },
    bindings: {
      title: 'coreEditor.section.bindings',
      description: 'coreEditor.sectionDesc.bindings',
    },
    presets: {
      title: 'coreEditor.section.presets',
      description: 'coreEditor.sectionDesc.presets',
    },
    assignments: {
      title: 'coreEditor.blaze.assignments',
      description: 'coreEditor.blaze.assignmentsHint',
    },
    api: {
      title: 'coreEditor.section.api',
      description: 'coreEditor.sectionDesc.api',
    },
    advanced: {
      title: 'coreEditor.section.advanced',
      description: 'coreEditor.sectionDesc.advanced',
    },
  }

function headerForSection(kind: EditorDocument['kind'], section: EditorTab): HeaderConfig | undefined {
  return kind === 'wg' ? WIREGUARD_HEADERS[section as WgCoreSection] : XRAY_HEADERS[section as XrayCoreSection]
}

function useVisitedXrayAssignments(canRead: boolean, activeSection: EditorTab) {
  const [visited, setVisited] = useState(false)
  useLayoutEffect(() => {
    if (canRead && activeSection === 'assignments') setVisited(true)
  }, [activeSection, canRead])
  return visited
}

function useXrayAdapterState(documentId: string) {
  const dir = useDirDetection()
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const document = useXrayEditorDocument(documentId)
  const { kind, validId } = document
  const canReadAssignments = getCoreEditorAdapter(kind).capabilities.assignments && validId &&
    hasPermission(admin, 'nodes', 'read') && hasPermission(admin, 'cores', 'read')
  const canApplyAssignments = canReadAssignments && hasPermission(admin, 'nodes', 'update_core')
  const canOpenHistory = kind === 'xray' && hasPermission(admin, 'cores', 'read') && hasPermission(admin, 'cores', 'update')
  const activeSection = useEditorTabUrl(canReadAssignments)
  const [headerAddPulse, setHeaderAddPulse] = useState<SectionHeaderAddPulse>({ target: '', n: 0 })
  const [headerAddEpoch, setHeaderAddEpoch] = useState(0)
  const visitedAssignments = useVisitedXrayAssignments(canReadAssignments, activeSection)
  useLayoutEffect(() => { setHeaderAddEpoch(value => value + 1) }, [activeSection, kind])
  const issueHeaderAdd = () => setHeaderAddPulse(previous => ({ target: String(activeSection), n: previous.n + 1 }))
  return { dir, t, document, canReadAssignments, canApplyAssignments, canOpenHistory, visitedAssignments,
    activeSection, headerAddPulse, headerAddEpoch, issueHeaderAdd }
}

type XrayAdapterProps = { model: ReturnType<typeof useXrayAdapterState> }

function XrayEditorHeader({ model }: XrayAdapterProps) {
  const { dir, t, document } = model
  const { kind, coreName, handleBack, handleNameChange, nameRequiredMessage, showNameRequired, xrayImportWarnings } = document
  return (
    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn('mt-0.5 h-11 w-11 shrink-0 sm:mt-0', dir === 'rtl' && 'rotate-180')}
          onClick={handleBack}
          aria-label={t('back', { defaultValue: 'Back' })}
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="grid max-w-2xl grid-cols-[1fr_auto] items-center gap-2 sm:gap-3">
            <Input
              value={coreName}
              onChange={event => handleNameChange(event.target.value)}
              isError={showNameRequired}
              className="h-10 font-medium"
              placeholder={showNameRequired ? nameRequiredMessage : t('coreConfigModal.namePlaceholder', { defaultValue: 'Core name' })}
              aria-label={t('coreConfigModal.namePlaceholder')}
              aria-invalid={showNameRequired}
            />
            <Badge variant="outline" aria-label={t('coreConfigModal.backendType', { defaultValue: 'Backend type' })}>
              {kind === 'wg' ? 'AmneziaWG / WireGuard' : 'Xray'}
            </Badge>
          </div>
          {kind === 'xray' && xrayImportWarnings.length > 0 && (
            <Alert>
              <AlertTitle>{t('coreEditor.importWarnings', { defaultValue: 'Import notes' })}</AlertTitle>
              <AlertDescription>
                <ul className="list-inside list-disc text-sm">
                  {xrayImportWarnings.slice(0, 6).map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        </div>
      </div>
    </div>
  )
}

type XrayRouteStage = 'loading' | 'error' | 'invalid' | 'unsupported' | 'hydrating' | 'ready'

function xrayEditorRouteStage(document: EditorDocument): XrayRouteStage {
  const { isNew, validId, isLoading, hydrated, isError, coreData, unsupportedType } = document
  if (!isNew && validId && isLoading) return 'loading'
  if (!isNew && validId && !hydrated && (isError || !coreData)) return 'error'
  if (!isNew && !validId) return 'invalid'
  if (unsupportedType && !hydrated) return 'unsupported'
  if (!hydrated) return 'hydrating'
  return 'ready'
}

function EditorLoadingState({ kind }: { kind?: 'wg' | 'xray' }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CoreEditorLoadingSkeleton coreKind={kind} />
    </div>
  )
}

function XrayEditorUnavailable({ model, stage }: XrayAdapterProps & { stage: Exclude<XrayRouteStage, 'ready'> }) {
  const { t, document } = model
  const { coreData, isFetching, handleBack, refetch } = document
  if (stage === 'loading') return <EditorLoadingState />
  if (stage === 'hydrating') return <EditorLoadingState kind={coreData?.type === 'wg' ? 'wg' : 'xray'} />
  if (stage === 'unsupported') return (
    <div className="space-y-4 p-4">
      <Alert variant="destructive"><AlertDescription>{t('coreEditor.session.unsupportedType')}</AlertDescription></Alert>
      <Button variant="outline" onClick={handleBack}>{t('coreEditor.backToList')}</Button>
    </div>
  )
  return (
    <div className="space-y-4 py-8">
      {stage === 'error' ? (
        <>
          <p role="alert" className="text-destructive text-sm">{t('coreEditor.loadFailed', { defaultValue: 'Could not load this core.' })}</p>
          <Button type="button" variant="outline" disabled={isFetching} onClick={() => { void refetch() }}>{t('nodes.infrastructure.refresh')}</Button>
        </>
      ) : <p className="text-muted-foreground text-sm">{t('coreEditor.invalidId', { defaultValue: 'Invalid core id.' })}</p>}
      <Button type="button" variant="outline" onClick={handleBack}>{t('coreEditor.backToList', { defaultValue: 'Back to cores' })}</Button>
    </div>
  )
}

function XrayEditorSectionHeader({ model }: XrayAdapterProps) {
  const section = headerForSection(model.document.kind, model.activeSection)
  if (!section) return null
  return (
    <PageHeader title={section.title} description={section.description}
      className="flex-wrap gap-x-3 gap-y-2 py-2 sm:gap-3 sm:py-3"
      buttonText={section.buttonText} onButtonClick={section.buttonText ? model.issueHeaderAdd : undefined}
    />
  )
}

function XrayDocumentStatus({ model }: XrayAdapterProps) {
  const { t, document } = model
  const { readFailed, remoteConflict, unsupportedType, isFetching, refetch, rawPending, revisionUnavailable } = document
  const failure = unsupportedType ? 'coreEditor.session.unsupportedType' : remoteConflict ? 'coreEditor.session.serverChanged' : 'coreEditor.session.readFailed'
  const missingRevision = revisionUnavailable && !readFailed && !unsupportedType
  return (
    <>
      {(readFailed || remoteConflict || unsupportedType) && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{t(failure)}</span>
            {readFailed && <Button variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch() }}>{t('nodes.infrastructure.refresh')}</Button>}
          </AlertDescription>
        </Alert>
      )}
      {missingRevision && <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span>{t('coreEditor.session.revisionUnavailable', { defaultValue: 'The current Core revision is unavailable. Refresh before saving or applying.' })}</span>
        <Button variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>{t('nodes.infrastructure.refresh')}</Button>
      </AlertDescription></Alert>}
      {rawPending && <Alert><AlertDescription>{t('coreEditor.session.rawPending')}</AlertDescription></Alert>}
    </>
  )
}

function XrayBindingStatus({ model }: XrayAdapterProps) {
  const { t, document } = model
  if (document.validationReadiness === 'checking') return (
    <p role="status" className="text-muted-foreground text-sm">
      {t('coreEditor.session.checkingBindings', { defaultValue: 'Checking managed preset bindings…' })}
    </p>
  )
  if (document.validationReadiness !== 'unavailable') return null
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex items-center justify-between gap-2">
        <span>{t('coreEditor.session.bindingsUnavailable', { defaultValue: 'Could not verify managed preset bindings. Refresh before saving.' })}</span>
        <Button variant="outline" size="sm" onClick={() => void document.refetchBindings()}>{t('nodes.infrastructure.refresh')}</Button>
      </AlertDescription>
    </Alert>
  )
}

function XrayAssignmentWorkspace({ model }: XrayAdapterProps) {
  const { document, activeSection, canReadAssignments, canApplyAssignments, visitedAssignments } = model
  const { admin } = useAdmin()
  const actorScope = admin ? JSON.stringify([admin.id ?? null, admin.username]) : ''
  const showing = activeSection === 'assignments'
  if (!canReadAssignments || (!showing && !visitedAssignments)) return null
  return <div hidden={!showing}>
    <XrayAssignments key={JSON.stringify([actorScope, document.numericId, canApplyAssignments])} actorScope={actorScope} coreId={document.numericId} revision={document.revision} canApply={canApplyAssignments}
      blocked={document.saveBlocked || document.hasActualChanges || document.saving || document.revision === null} />
  </div>
}

function XrayEditorSectionContent({ model }: XrayAdapterProps) {
  const { document, activeSection, headerAddPulse, headerAddEpoch } = model
  if (document.kind === 'wg') return activeSection === 'advanced' ? <XrayAdvancedSection /> : <WireGuardCoreForm />
  return <>
    {activeSection !== 'assignments' && <XrayCoreEditor headerAddPulse={headerAddPulse} headerAddEpoch={headerAddEpoch}
      onPresetPendingChange={document.handlePresetPendingChange} />}
    <XrayAssignmentWorkspace model={model} />
  </>
}

function XrayWorkspaceMain({ model }: XrayAdapterProps) {
  return (
    <div className="space-y-3">
      <XrayDocumentStatus model={model} />
      <XrayBindingStatus model={model} />
      <CoreValidationOverview items={model.document.preSaveIssues} />
      <XrayEditorSectionContent model={model} />
    </div>
  )
}

function xrayWorkspaceIdentity(d: EditorDocument) {
  return {
    engine: d.kind,
    documentId: d.isNew || !d.validId ? null : d.numericId,
    revision: d.revision,
    name: d.coreName,
    dirty: d.hasActualChanges,
    navigationDirty: d.hasActualChanges,
    blockInDocumentNavigation: d.rawPending,
    canSave: d.canSaveCore,
  }
}

function xrayWorkspaceSession(d: EditorDocument, t: KeyTranslator, canOpenHistory: boolean): ComponentProps<typeof CoreEditorWorkspace>['session'] {
  const { kind, isNew } = d
  return {
    ...xrayWorkspaceIdentity(d),
    undo: d.undo,
    redo: d.redo,
    openVersion: canOpenHistory && d.revision !== null ? d.openVersion : undefined,
    saveLabel: d.isNew ? t('create', { defaultValue: 'Create' }) : undefined,
    onSave: d.handleSave,
    onDiscard: d.handleDiscard,
    onCancel: d.handleBack,
    saving: d.saving,
    isSaving: d.isSaving,
    showRestart: getCoreEditorAdapter(kind).capabilities.nodeRestart && !isNew,
    restartNodes: d.restartNodes,
    onRestartChange: d.setRestartNodes,
  }
}

function XrayLoadedWorkspace({ model }: XrayAdapterProps) {
  const { document, canReadAssignments, canOpenHistory, t } = model
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col" inert={document.saving || undefined} aria-busy={document.saving}>
        <PersistValidationContext.Provider value={document.preSaveIssues}>
          <CoreEditorWorkspace
            header={<XrayEditorHeader model={model} />}
            sectionHeader={headerForSection(document.kind, model.activeSection) ? <XrayEditorSectionHeader model={model} /> : undefined}
            tabs={<CoreSectionTabs canReadAssignments={canReadAssignments} />}
            main={<XrayWorkspaceMain model={model} />}
            session={xrayWorkspaceSession(document, t, canOpenHistory)}
          />
        </PersistValidationContext.Provider>
      </div>
    </div>
  )
}

export default function XrayEditorAdapter({ documentId }: { documentId: string }) {
  const model = useXrayAdapterState(documentId)
  const stage = xrayEditorRouteStage(model.document)
  return stage === 'ready' ? <XrayLoadedWorkspace model={model} /> : <XrayEditorUnavailable model={model} stage={stage} />
}

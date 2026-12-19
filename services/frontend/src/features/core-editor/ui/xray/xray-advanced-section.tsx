import { Label } from '@/shared/ui/label'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { ConfigDiffPanel } from '../shared/config-diff-panel'
import { JsonCodeEditorPanel } from '../shared/json-code-editor-panel'
import { XrayDraftImport } from './xray-draft-import'
import { useCoreEditorStore } from '../../model/core-editor-store'
import { isJsonRecord, mergeXrayRawSection, readXrayRawTab, type XrayRawTab } from '../../model/xray-raw-draft'
import { useCoreDraftMonacoSync } from '../../model/use-core-draft-sync'
import { getCoreEditorAdapter } from '../../lib/core-editor-adapters'
import useDirDetection from '@/shared/lib/use-dir-detection'
import type { JsonValue } from '@waylane/xray-config-kit'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

interface JsonValidationState {
  isValid: boolean
  error?: string
}

const xrayModelAdapter = getCoreEditorAdapter('xray')

type AdvancedTab = XrayRawTab

const FILTER_TABS: ReadonlyArray<Exclude<AdvancedTab, 'all'>> = ['inbounds', 'outbounds', 'routing']

function safeParseObject(json: string): Record<string, unknown> | null {
  const result = readXrayRawTab(json, 'all')
  return result.ok && isJsonRecord(result.parsed) ? result.parsed : null
}

/** Slice the persisted config into the JSON the user edits for a given tab. */
function projectForTab(fullConfig: Record<string, unknown> | null, tab: AdvancedTab): unknown {
  if (!fullConfig) return null
  if (tab === 'all') return fullConfig
  if (tab === 'inbounds') return Array.isArray(fullConfig.inbounds) ? fullConfig.inbounds : []
  if (tab === 'outbounds') return Array.isArray(fullConfig.outbounds) ? fullConfig.outbounds : []
  if (tab === 'routing') {
    const routing = fullConfig.routing
    if (routing && typeof routing === 'object' && !Array.isArray(routing)) {
      const rules = (routing as Record<string, unknown>).rules
      return Array.isArray(rules) ? rules : []
    }
    return []
  }
  return null
}

function useRawDraftSource() {
  const monacoJson = useCoreEditorStore(s => s.monacoJson)
  const setMonacoJson = useCoreEditorStore(s => s.setMonacoJson)
  const rawSectionPending = useCoreEditorStore(s => s.rawSectionPending)
  const monacoDirty = useCoreEditorStore(s => s.monacoDirty)
  const setRawSectionPending = useCoreEditorStore(s => s.setRawSectionPending)
  const rawPending = rawSectionPending || monacoDirty
  const xrayProfile = useCoreEditorStore(s => s.xrayProfile)
  const xrayBaseline = useCoreEditorStore(s => s.xrayBaseline)
  return { monacoJson, setMonacoJson, rawSectionPending, setRawSectionPending, rawPending, xrayProfile, xrayBaseline }
}

type Source = ReturnType<typeof useRawDraftSource>
type Text = ReturnType<typeof useTranslation>['t']

function useRawTabs() {
  const [showDiff, setShowDiff] = useState(false)
  const [activeTab, setActiveTab] = useState<AdvancedTab>('all')
  const [tabDraft, setTabDraft] = useState('')
  return { showDiff, setShowDiff, activeTab, setActiveTab, tabDraft, setTabDraft }
}

type TabsState = ReturnType<typeof useRawTabs>

function useRawValidation(t: Text) {
  const [jsonValidation, setJsonValidation] = useState<JsonValidationState>({ isValid: true })
  const validateJsonContent = useCallback((value: string, tab: AdvancedTab) => {
    const result = readXrayRawTab(value, tab)
    if (result.ok) setJsonValidation({ isValid: true })
    else setJsonValidation({ isValid: false, error: rawValidationMessage(result, t) })
    return result
  }, [t])
  return { jsonValidation, setJsonValidation, validateJsonContent }
}

function rawValidationMessage(result: Exclude<ReturnType<typeof readXrayRawTab>, { ok: true }>, t: Text): string {
  if (result.reason === 'syntax') return result.message
  return t(result.reason === 'array' ? 'coreEditor.session.rawArrayRequired' : 'coreEditor.session.rawObjectRequired')
}

type Validation = ReturnType<typeof useRawValidation>

function useRawTabEffects({ monacoJson, rawSectionPending }: Source, { activeTab, setTabDraft, tabDraft, showDiff }: TabsState, validation: Validation) {
  const { validateJsonContent } = validation
  useEffect(() => {
    if (activeTab === 'all' || rawSectionPending) return
    const full = safeParseObject(monacoJson)
    const slice = projectForTab(full, activeTab)
    setTabDraft(JSON.stringify(slice ?? [], null, 2))
  }, [activeTab, monacoJson, rawSectionPending, setTabDraft])
  useEffect(() => {
    if (showDiff) return
    const value = activeTab === 'all' ? monacoJson : tabDraft
    validateJsonContent(value, activeTab)
  }, [monacoJson, tabDraft, activeTab, showDiff, validateJsonContent])
}

function useMonacoValidation(tabs: TabsState, validation: Validation) {
  const { activeTab, tabDraft } = tabs
  const { setJsonValidation, validateJsonContent } = validation
  const handleEditorValidation = useCallback(
    (markers: {message: string}[]) => {
      const value = activeTab === 'all' ? useCoreEditorStore.getState().monacoJson : tabDraft
      const result = validateJsonContent(value, activeTab)
      if (!result.ok && result.reason !== 'syntax') return
      if (markers[0]) {
        setJsonValidation({ isValid: false, error: markers[0].message })
        toast.error(markers[0].message, { duration: 3000 })
      }
    },
    [activeTab, tabDraft, validateJsonContent, setJsonValidation],
  )
  return handleEditorValidation
}

type RawSourceWriter = Pick<Source, 'setMonacoJson' | 'monacoJson' | 'setRawSectionPending'>
type RawTabWriter = Pick<TabsState, 'activeTab' | 'setTabDraft'>
function editRawTab(source: RawSourceWriter, tabs: RawTabWriter, validate: Validation['validateJsonContent'], value: string) {
  const { activeTab, setTabDraft } = tabs
  if (activeTab === 'all') return
  setTabDraft(value)
  const result = validate(value, activeTab)
  const full = safeParseObject(source.monacoJson)
  if (!result.ok || !Array.isArray(result.parsed) || !full) return source.setRawSectionPending(true)
  const merged = mergeXrayRawSection(full, activeTab, result.parsed)
  source.setMonacoJson(JSON.stringify(merged, null, 2), { dirty: true })
  source.setRawSectionPending(false)
}

function useRawChange(source: Source, tabs: TabsState, validation: Validation) {
  const { activeTab, setTabDraft } = tabs
  const { setMonacoJson, monacoJson, setRawSectionPending } = source
  const { validateJsonContent } = validation
  const handleAllJsonChange = useCallback((value: string) => {
    const result = validateJsonContent(value, 'all')
    setMonacoJson(value, { dirty: true })
    setRawSectionPending(!result.ok)
  }, [setMonacoJson, setRawSectionPending, validateJsonContent])
  const handleTabJsonChange = useCallback((value: string) => {
    editRawTab({ setMonacoJson, monacoJson, setRawSectionPending }, { activeTab, setTabDraft }, validateJsonContent, value)
  }, [activeTab, monacoJson, setMonacoJson, setRawSectionPending, setTabDraft, validateJsonContent])
  return activeTab === 'all' ? handleAllJsonChange : handleTabJsonChange
}

function projectedDiff(tab: AdvancedTab, profile: Source['xrayProfile']): JsonValue {
  if (!profile) return {}
  try {
    const config = xrayModelAdapter.serializeDocument(profile)
    const cloned = JSON.parse(JSON.stringify(config)) as Record<string, unknown>
    return (projectForTab(cloned, tab) ?? {}) as JsonValue
  } catch {
    return {}
  }
}

function useRawDiff({ xrayBaseline, xrayProfile }: Source, tab: AdvancedTab) {
  const beforeJson = useMemo(() => projectedDiff(tab, xrayBaseline), [tab, xrayBaseline])
  const afterJson = useMemo(() => projectedDiff(tab, xrayProfile), [tab, xrayProfile])
  return { beforeJson, afterJson }
}

function useAdvancedRawEditor() {
  const { t } = useTranslation()
  const source = useRawDraftSource()
  const tabs = useRawTabs()
  const validation = useRawValidation(t)
  useCoreDraftMonacoSync()
  useRawTabEffects(source, tabs, validation)
  const handleEditorValidation = useMonacoValidation(tabs, validation)
  const editorOnChange = useRawChange(source, tabs, validation)
  const diff = useRawDiff(source, tabs.activeTab)
  const editorValue = tabs.activeTab === 'all' ? source.monacoJson : tabs.tabDraft
  return { ...tabs, ...diff, t, jsonValidation: validation.jsonValidation, rawPending: source.rawPending, editorValue, editorOnChange, handleEditorValidation }
}

export function XrayAdvancedSection() {
  const dir = useDirDetection()
  const { t, showDiff, setShowDiff, rawPending, activeTab, setActiveTab, beforeJson, afterJson,
    editorValue, editorOnChange, handleEditorValidation, jsonValidation } = useAdvancedRawEditor()
  return (
    <div className="space-y-4">
      <div className="border-border bg-muted/15 rounded-lg border p-4 shadow-sm">
        <div className="flex gap-3 sm:gap-4">
          <Switch id="show-diff" className="mt-0.5 shrink-0" checked={showDiff} onCheckedChange={setShowDiff} disabled={rawPending} aria-describedby={showDiff ? undefined : 'show-diff-hint'} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor="show-diff" className="block cursor-pointer text-sm leading-snug font-medium">
              {t('coreEditor.advanced.showDiff', { defaultValue: 'Show diff vs last saved' })}
            </Label>
            {!showDiff && (
              <p id="show-diff-hint" className="text-muted-foreground text-xs leading-relaxed">
                {t('coreEditor.advanced.autoApplyHint', {
                  defaultValue: 'Valid JSON is merged into the draft automatically after you stop typing.',
                })}
              </p>
            )}
            {showDiff && (
              <p className="text-muted-foreground text-xs leading-relaxed">
                {t('coreEditor.advanced.diffModeHint', {
                  defaultValue: 'Green and red lines show additions and removals compared to the last saved version.',
                })}
              </p>
            )}
          </div>
        </div>
      </div>

      <Tabs dir={dir} value={activeTab} onValueChange={value => { if (!rawPending) setActiveTab(value as AdvancedTab) }} className="min-w-0">
        <div className="-mx-1 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsList dir={dir} className="inline-flex h-10 w-auto">
            <TabsTrigger value="all" className="px-3" disabled={rawPending && activeTab !== 'all'}>
              {t('coreEditor.advanced.tabs.all', { defaultValue: 'All' })}
            </TabsTrigger>
            {FILTER_TABS.map(tab => (
              <TabsTrigger key={tab} value={tab} className="px-3" disabled={rawPending && activeTab !== tab}>
                {tab === 'inbounds' && t('coreEditor.section.inbounds', { defaultValue: 'Inbounds' })}
                {tab === 'outbounds' && t('coreEditor.section.outbounds', { defaultValue: 'Outbounds' })}
                {tab === 'routing' && t('coreEditor.advanced.tabs.routingRules', { defaultValue: 'Routing Rules' })}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      </Tabs>

      <XrayDraftImport active={activeTab === 'all' && !showDiff} />
      {showDiff ? (
        <ConfigDiffPanel before={beforeJson} after={afterJson} />
      ) : (
        <div className="space-y-2">
          <JsonCodeEditorPanel value={editorValue} onChange={editorOnChange} onValidate={handleEditorValidation} />
          {jsonValidation.error && !jsonValidation.isValid ? (
            <p role="alert" className="text-destructive text-[0.8rem] font-medium">
              {jsonValidation.error}
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}

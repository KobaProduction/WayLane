import { Label } from '@/shared/ui/label'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { ConfigDiffPanel } from '../shared/config-diff-panel'
import { JsonCodeEditorPanel } from '../shared/json-code-editor-panel'
import { useCoreEditorStore } from '../../model/core-editor-store'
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
const wireGuardModelAdapter = getCoreEditorAdapter('wg')

type AdvancedTab = 'all' | 'inbounds' | 'outbounds' | 'routing'

const FILTER_TABS: ReadonlyArray<Exclude<AdvancedTab, 'all'>> = ['inbounds', 'outbounds', 'routing']

function safeParseObject(json: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(json)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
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

/** Merge the tab-scoped value back into the full config. */
function mergeTabValueIntoConfig(fullConfig: Record<string, unknown>, tab: AdvancedTab, tabValue: unknown): Record<string, unknown> {
  if (tab === 'all') {
    return tabValue && typeof tabValue === 'object' && !Array.isArray(tabValue) ? (tabValue as Record<string, unknown>) : fullConfig
  }
  if (tab === 'inbounds') return { ...fullConfig, inbounds: tabValue }
  if (tab === 'outbounds') return { ...fullConfig, outbounds: tabValue }
  if (tab === 'routing') {
    const prevRouting = fullConfig.routing && typeof fullConfig.routing === 'object' && !Array.isArray(fullConfig.routing) ? (fullConfig.routing as Record<string, unknown>) : {}
    return { ...fullConfig, routing: { ...prevRouting, rules: tabValue } }
  }
  return fullConfig
}

function useRawDraftSource() {
  const kind = useCoreEditorStore(s => s.kind)
  const monacoJson = useCoreEditorStore(s => s.monacoJson)
  const setMonacoJson = useCoreEditorStore(s => s.setMonacoJson)
  const rawSectionPending = useCoreEditorStore(s => s.rawSectionPending)
  const monacoDirty = useCoreEditorStore(s => s.monacoDirty)
  const setRawSectionPending = useCoreEditorStore(s => s.setRawSectionPending)
  const rawPending = rawSectionPending || monacoDirty
  const xrayProfile = useCoreEditorStore(s => s.xrayProfile)
  const xrayBaseline = useCoreEditorStore(s => s.xrayBaseline)
  const wgDraft = useCoreEditorStore(s => s.wgDraft)
  const wgBaseline = useCoreEditorStore(s => s.wgBaseline)
  return { kind, monacoJson, setMonacoJson, rawSectionPending, setRawSectionPending, rawPending, xrayProfile, xrayBaseline, wgDraft, wgBaseline }
}

type Source = ReturnType<typeof useRawDraftSource>
type Text = ReturnType<typeof useTranslation>['t']

function useRawTabs(kind: Source['kind']) {
  const [showDiff, setShowDiff] = useState(false)
  const [activeTab, setActiveTab] = useState<AdvancedTab>('all')
  const [tabDraft, setTabDraft] = useState<string>('')
  const filterTabsAvailable = kind === 'xray'
  const effectiveTab: AdvancedTab = filterTabsAvailable ? activeTab : 'all'
  useEffect(() => {
    if (!filterTabsAvailable && activeTab !== 'all') {
      setActiveTab('all')
    }
  }, [filterTabsAvailable, activeTab])
  return { showDiff, setShowDiff, activeTab, setActiveTab, tabDraft, setTabDraft, filterTabsAvailable, effectiveTab }
}

type TabsState = ReturnType<typeof useRawTabs>

function useRawValidation() {
  const [jsonValidation, setJsonValidation] = useState<JsonValidationState>({ isValid: true })
  const validateJsonContent = useCallback((value: string, showToast = false) => {
    try {
      JSON.parse(value)
      setJsonValidation({ isValid: true })
      return true
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Invalid JSON'
      setJsonValidation({ isValid: false, error: errorMessage })
      if (showToast) {
        toast.error(errorMessage, { duration: 3000 })
      }
      return false
    }
  }, [])
  return { jsonValidation, setJsonValidation, validateJsonContent }
}

type Validation = ReturnType<typeof useRawValidation>

function useRawTabEffects({ monacoJson, rawSectionPending }: Source, { effectiveTab, setTabDraft, tabDraft, showDiff }: TabsState, validation: Validation) {
  const { setJsonValidation, validateJsonContent } = validation
  useEffect(() => {
    if (effectiveTab === 'all' || rawSectionPending) return
    const full = safeParseObject(monacoJson)
    const slice = projectForTab(full, effectiveTab)
    setTabDraft(JSON.stringify(slice ?? [], null, 2))
    setJsonValidation({ isValid: true })
  }, [effectiveTab, monacoJson, rawSectionPending, setTabDraft, setJsonValidation])
  useEffect(() => {
    if (showDiff || rawSectionPending) return
    const value = effectiveTab === 'all' ? monacoJson : tabDraft
    validateJsonContent(value)
  }, [monacoJson, tabDraft, effectiveTab, showDiff, rawSectionPending, validateJsonContent])
}

function useMonacoValidation(tabs: TabsState, validation: Validation) {
  const { effectiveTab, tabDraft } = tabs
  const { setJsonValidation, validateJsonContent } = validation
  const handleEditorValidation = useCallback(
    (markers: {message: string}[]) => {
      const hasErrors = markers.length > 0
      if (hasErrors) {
        setJsonValidation({ isValid: false, error: markers[0].message })
        toast.error(markers[0].message, { duration: 3000 })
      } else {
        const value = effectiveTab === 'all' ? useCoreEditorStore.getState().monacoJson : tabDraft
        validateJsonContent(value, true)
      }
    },
    [effectiveTab, tabDraft, validateJsonContent, setJsonValidation],
  )
  return handleEditorValidation
}

type RawSourceWriter = Pick<Source, 'setMonacoJson' | 'monacoJson' | 'setRawSectionPending'>
type RawTabWriter = Pick<TabsState, 'effectiveTab' | 'setTabDraft'>
type RawValidationWriter = Pick<Validation, 'validateJsonContent' | 'setJsonValidation'>

function saveRawArray(source: RawSourceWriter, tab: AdvancedTab, validation: RawValidationWriter, full: Record<string, unknown>, value: string, t: Text) {
  try {
    const parsedSlice = JSON.parse(value)
    if (!Array.isArray(parsedSlice)) {
      source.setRawSectionPending(true)
      validation.setJsonValidation({ isValid: false, error: t('coreEditor.session.rawArrayRequired') })
      return
    }
    const merged = mergeTabValueIntoConfig(full, tab, parsedSlice)
    source.setMonacoJson(JSON.stringify(merged, null, 2), { dirty: true })
    source.setRawSectionPending(false)
  } catch {
    source.setRawSectionPending(true)
  }
}

function editRawTab(source: RawSourceWriter, tabs: RawTabWriter, validation: RawValidationWriter, value: string, t: Text) {
  tabs.setTabDraft(value)
  if (!validation.validateJsonContent(value)) return source.setRawSectionPending(true)
  const full = safeParseObject(source.monacoJson)
  if (!full) return source.setRawSectionPending(true)
  saveRawArray(source, tabs.effectiveTab, validation, full, value, t)
}

function useRawChange(source: Source, tabs: TabsState, validation: Validation, t: Text) {
  const { effectiveTab, setTabDraft } = tabs
  const { setMonacoJson, monacoJson, setRawSectionPending } = source
  const { validateJsonContent, setJsonValidation } = validation
  const handleAllJsonChange = useCallback((value: string) => {
    setMonacoJson(value, { dirty: true })
    validateJsonContent(value)
  }, [setMonacoJson, validateJsonContent])
  const handleTabJsonChange = useCallback((value: string) => {
    editRawTab({ setMonacoJson, monacoJson, setRawSectionPending }, { effectiveTab, setTabDraft },
      { validateJsonContent, setJsonValidation }, value, t)
  }, [effectiveTab, monacoJson, setMonacoJson, setRawSectionPending, setTabDraft, validateJsonContent, setJsonValidation, t])
  return effectiveTab === 'all' ? handleAllJsonChange : handleTabJsonChange
}

function projectedDiff(kind: Source['kind'], tab: AdvancedTab, wg: Source['wgDraft'], xray: Source['xrayProfile']): JsonValue {
  try {
    let full: unknown
    if (kind === 'wg' && wg) full = wireGuardModelAdapter.serializeDocument(wg)
    else if (kind === 'xray' && xray) full = xrayModelAdapter.serializeDocument(xray)
    else return {} as JsonValue
    const cloned = JSON.parse(JSON.stringify(full)) as Record<string, unknown>
    return (projectForTab(cloned, tab) ?? {}) as JsonValue
  } catch {
    return {} as JsonValue
  }
}

function useRawDiff({ kind, wgBaseline, xrayBaseline, wgDraft, xrayProfile }: Source, tab: AdvancedTab) {
  const beforeJson = useMemo(() => projectedDiff(kind, tab, wgBaseline, xrayBaseline), [kind, tab, wgBaseline, xrayBaseline])
  const afterJson = useMemo(() => projectedDiff(kind, tab, wgDraft, xrayProfile), [kind, tab, wgDraft, xrayProfile])
  return { beforeJson, afterJson }
}

function useAdvancedRawEditor() {
  const { t } = useTranslation()
  const source = useRawDraftSource()
  const tabs = useRawTabs(source.kind)
  const validation = useRawValidation()
  useCoreDraftMonacoSync()
  useRawTabEffects(source, tabs, validation)
  const handleEditorValidation = useMonacoValidation(tabs, validation)
  const editorOnChange = useRawChange(source, tabs, validation, t)
  const diff = useRawDiff(source, tabs.effectiveTab)
  const editorValue = tabs.effectiveTab === 'all' ? source.monacoJson : tabs.tabDraft
  return { ...tabs, ...diff, t, jsonValidation: validation.jsonValidation, rawPending: source.rawPending, editorValue, editorOnChange, handleEditorValidation }
}

export function XrayAdvancedSection() {
  const dir = useDirDetection()
  const { t, showDiff, setShowDiff, rawPending, filterTabsAvailable, activeTab, setActiveTab, beforeJson, afterJson,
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

      {filterTabsAvailable && (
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
      )}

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

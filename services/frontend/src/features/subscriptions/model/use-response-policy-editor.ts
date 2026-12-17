import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { previewResponsePolicy, readResponsePolicies, updateResponsePolicies } from '../api/response-policies'
import {
  POLICY_REASONS, getNotice, withNotice, responsePolicyErrors, reconcileSavedResponsePolicyDraft,
  type PolicyLanguage, type PolicyReason, type ResponsePolicy, type ResponsePolicySnapshot,
  type ResponseRule, type ResponsePreview,
} from './response-policy-contract'
import { activePolicyReason, moveResponseRule, withoutTranslation } from './response-policy-draft'
export const RESPONSE_POLICY_TABS = ['rules', 'messages', 'external', 'preview'] as const
export type ResponsePolicyTab = typeof RESPONSE_POLICY_TABS[number]
const EMPTY: ResponsePolicy = { enabled: false, rules: [], notices: {}, external_denial_codes: [] }
export const formats = ['links_base64', 'links', 'clash', 'xray', 'sing_box'] as const

function failureKey(error: unknown): string {
  const e = error as { status?: number }
  if (e.status === 409) return 'errorConflict'
  if (e.status === 422) return 'errorValidation'
  return 'errorGeneral'
}

type DraftSetter = Dispatch<SetStateAction<ResponsePolicy>>
type PolicyCopy = (key: string) => string
type Translate = ReturnType<typeof useTranslation>['t']

function usePolicyText() {
  const { t, i18n } = useTranslation()
  const tc = (key: string) => t(`subscriptionResponsePolicy.ui.${key}`)
  const describeReason = (value: string) => value.startsWith('external:')
    ? `${tc('reason.externalCode')}: ${value.slice('external:'.length)}`
    : tc(`reason.${value}`)
  return { t, i18n, tc, describeReason }
}

function usePolicyPermission() {
  const { admin } = useAdmin()
  const canRead = hasPermission(admin, 'settings', 'read')
  const canUpdate = hasPermission(admin, 'settings', 'update')
  return { canRead, canUpdate }
}

function usePolicyLanguage(urlLanguage: PolicyLanguage) {
  const [language, setLanguage] = useState<PolicyLanguage>(urlLanguage)
  const editingLanguageRef = useRef<PolicyLanguage>(urlLanguage)
  useEffect(() => {
    if (editingLanguageRef.current !== urlLanguage) {
      editingLanguageRef.current = urlLanguage
      setLanguage(urlLanguage)
    }
  }, [urlLanguage])
  function changeLanguage(nextLanguage: PolicyLanguage) {
    editingLanguageRef.current = nextLanguage
    setLanguage(nextLanguage)
  }
  return { language, editingLanguageRef, changeLanguage }
}

function usePolicyDraft(t: Translate) {
  const [draft, setDraft] = useState<ResponsePolicy>(EMPTY)
  const validation = useMemo(() => responsePolicyErrors(draft, (key, fallback) => t(
    `subscriptionResponsePolicy.ui.validation.${key}`, { defaultValue: fallback },
  )), [draft, t])
  const reasons = useMemo(() => [
    ...POLICY_REASONS,
    ...draft.external_denial_codes.map(code => `external:${code}` as const),
  ], [draft.external_denial_codes])
  return { draft, setDraft, validation, reasons }
}

type PolicyDraft = ReturnType<typeof usePolicyDraft>
type PolicyPermission = ReturnType<typeof usePolicyPermission>
type PolicyLocale = ReturnType<typeof usePolicyLanguage>
type PolicyText = ReturnType<typeof usePolicyText>

function useStorageState() {
  const [saved, setSaved] = useState<ResponsePolicySnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [confirmEnable, setConfirmEnable] = useState(false)
  return { saved, setSaved, loading, setLoading, saving, setSaving, error, setError, conflict, setConflict,
    confirmDiscard, setConfirmDiscard, confirmEnable, setConfirmEnable }
}

type Storage = ReturnType<typeof useStorageState>

function useFetchPolicy(
  canRead: boolean, store: Storage, setDraft: DraftSetter, resetPreview: () => void,
) {
  const { setLoading, setSaved, setConflict, setError } = store
  const fetchCurrent = useCallback(async () => {
    if (!canRead) return
    setLoading(true)
    try {
      const response = await readResponsePolicies()
      setDraft(response.config)
      setSaved(response)
      setConflict(false)
      setError('')
      resetPreview()
    } catch (reason) { setError(failureKey(reason)) }
    finally { setLoading(false) }
  }, [canRead, setDraft, setSaved, setConflict, setError, setLoading, resetPreview])
  useEffect(() => { void fetchCurrent() }, [fetchCurrent])
  return fetchCurrent
}

async function savePolicy(
  storage: Storage, state: PolicyDraft, canUpdate: boolean, dirty: boolean, tc: PolicyCopy,
) {
  const { saved, saving, conflict, setSaving, setSaved, setError, setConflict } = storage
  const { draft, setDraft, validation } = state
    if (!canUpdate || !saved || !dirty || saving || conflict || validation.length) return
    setSaving(true)
    try {
      const result = await updateResponsePolicies(saved.revision, draft)
      // A delayed save must not erase edits made after the request was sent.
      setDraft(current => reconcileSavedResponsePolicyDraft(current, draft, result.config))
      setSaved(result)
      setError('')
      setConflict(false)
      toast.success(tc('toastSaved'))
    } catch (reason) {
      const e = reason as { status?: number }
      setError(failureKey(reason))
      if (e.status === 409) setConflict(true)
    } finally { setSaving(false) }
}

function usePolicyStorage(state: PolicyDraft, permissions: PolicyPermission, resetPreview: () => void, tc: PolicyCopy) {
  const storage = useStorageState()
  const { saved, loading, saving, error, conflict, confirmDiscard, setConfirmDiscard, confirmEnable, setConfirmEnable } = storage
  const { canRead, canUpdate } = permissions
  const canEdit = canUpdate && !loading && !saving
  const dirty = saved !== null && JSON.stringify(saved.config) !== JSON.stringify(state.draft)
  const fetchCurrent = useFetchPolicy(canRead, storage, state.setDraft, resetPreview)
  return {
    saved, loading, saving, error, conflict, confirmDiscard, setConfirmDiscard, confirmEnable, setConfirmEnable,
    canEdit, dirty, fetchCurrent, save: () => savePolicy(storage, state, canUpdate, dirty, tc),
  }
}

function usePreviewState() {
  const [requestedPreviewReason, setPreviewReason] = useState<PolicyReason>('device_limit')
  const [previewAgent, setPreviewAgent] = useState('Happ/2.0')
  const [previewAccept, setPreviewAccept] = useState('*/*')
  const [previewFormat, setPreviewFormat] = useState<(typeof formats)[number]>('links_base64')
  const [preview, setPreview] = useState<{ data: ResponsePreview; signature: string } | null>(null)
  const [previewPending, setPreviewPending] = useState(false)
  const resetPreview = useCallback(() => setPreview(null), [setPreview])
  return { requestedPreviewReason, setPreviewReason, previewAgent, setPreviewAgent, previewAccept, setPreviewAccept,
    previewFormat, setPreviewFormat, preview, setPreview, previewPending, setPreviewPending, resetPreview }
}

type PreviewState = ReturnType<typeof usePreviewState>

async function runPreviewRequest(
  { draft, validation }: PolicyDraft, previewState: PreviewState, tc: PolicyCopy, canRead: boolean,
  language: PolicyLanguage, previewReason: PolicyReason, previewSignature: string,
) {
  const { previewPending, setPreviewPending, previewAgent, previewAccept, previewFormat, setPreview } = previewState
    if (validation.length || previewPending || !canRead) return
    setPreviewPending(true)
    const signature = previewSignature
    try {
      const result = await previewResponsePolicy({
        config: draft, user_agent: previewAgent, accept: previewAccept,
        accept_language: language, client_format: previewFormat,
        reason: previewReason,
      })
      setPreview({ data: result, signature })
    } catch (reason) { toast.error(tc(failureKey(reason))) }
    finally { setPreviewPending(false) }
}

function usePolicyPreview(draftState: PolicyDraft, language: PolicyLanguage, canRead: boolean, tc: PolicyCopy) {
  const input = usePreviewState()
  const { draft, reasons } = draftState
  const { requestedPreviewReason, previewAgent, previewAccept, previewFormat, preview, previewPending, resetPreview } = input
  const previewReason = activePolicyReason(reasons, requestedPreviewReason)
  const previewSignature = JSON.stringify({ draft, previewAgent, previewAccept, previewFormat, previewReason, language })
  return {
    preview, previewPending, resetPreview, previewSignature, previewReason, previewAgent, previewAccept, previewFormat,
    setPreviewReason: input.setPreviewReason, setPreviewAgent: input.setPreviewAgent,
    setPreviewAccept: input.setPreviewAccept, setPreviewFormat: input.setPreviewFormat,
    runPreview: () => runPreviewRequest(draftState, input, tc, canRead, language, previewReason, previewSignature),
  }
}

function defaultRule(name: string): ResponseRule {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return { id: 'rule-' + id, name, ua_match: 'contains', ua_value: '', reason: 'device_limit', mode: 'http_error' }
}

function changePolicyEnabled(setDraft: DraftSetter, resetPreview: () => void, enabled: boolean) {
  setDraft(current => ({ ...current, enabled }))
  resetPreview()
}

function updatePolicyRule(setDraft: DraftSetter, resetPreview: () => void, index: number, patch: Partial<ResponseRule>) {
  setDraft(current => ({ ...current, rules: current.rules.map((rule, i) => i === index ? { ...rule, ...patch } : rule) }))
  resetPreview()
}

function ruleEdits(setDraft: DraftSetter, resetPreview: () => void, tc: PolicyCopy) {
  return {
    changeEnabled: (enabled: boolean) => changePolicyEnabled(setDraft, resetPreview, enabled),
    moveRule: (index: number, step: -1 | 1) =>
      setDraft(current => ({ ...current, rules: moveResponseRule(current.rules, index, step) })),
    removeRule: (id: string) => setDraft(current => ({ ...current, rules: current.rules.filter(rule => rule.id !== id) })),
    updateRule: (index: number, patch: Partial<ResponseRule>) => updatePolicyRule(setDraft, resetPreview, index, patch),
    addRule: () => {
      setDraft(current => ({ ...current, rules: [...current.rules, defaultRule(tc('addRuleName'))] }))
      resetPreview()
    },
  }
}

function useExternalCodes({ draft, setDraft }: PolicyDraft, tc: PolicyCopy) {
  const [newExternalCode, setNewExternalCode] = useState('')
  return {
    newExternalCode, setNewExternalCode,
    addExternalCode: () => addExternalCode(newExternalCode, setDraft, () => setNewExternalCode(''), tc),
    removeExternalCode: (code: string) => removeExternalCode(code, draft, setDraft, tc),
  }
}

function addExternalCode(raw: string, setDraft: DraftSetter, reset: () => void, tc: PolicyCopy) {
    const code = raw.trim().toUpperCase()
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(code) || ['ALLOW','OK','BOT_ERROR','ACCESS_GRANTED'].includes(code)) {
      toast.error(tc('invalidCode'))
      return
    }
    setDraft(current => ({ ...current, external_denial_codes: [...new Set([...current.external_denial_codes, code])] }))
    reset()
}

function removeExternalCode(code: string, draft: ResponsePolicy, setDraft: DraftSetter, tc: PolicyCopy) {
    if (draft.rules.some(rule => rule.reason === `external:${code}`)) {
      toast.error(tc('codeInUse'))
      return
    }
    setDraft(current => ({
      ...current,
      external_denial_codes: current.external_denial_codes.filter(item => item !== code),
    }))
  }
  
function fillPolicyNotice(setDraft: DraftSetter, editedReason: PolicyReason, language: PolicyLanguage, text: PolicyText) {
  setDraft(current => withNotice(current, editedReason, language, {
    title: text.describeReason(editedReason),
    lines: [text.i18n.getFixedT(language)('subscriptionResponsePolicy.ui.defaultNotice')],
  }))
}

function changePolicyNotice(
  setDraft: DraftSetter, editedReason: PolicyReason, locale: PolicyLocale, resetPreview: () => void,
  field: 'title' | 'lines', value: string,
) {
  setDraft(current => {
    const language = locale.editingLanguageRef.current
    const previous = getNotice(current, editedReason, language)
    const next = { ...previous, [field]: field === 'lines' ? value.split('\n') : value }
    return withNotice(current, editedReason, language, next)
  })
  resetPreview()
}

function usePolicyNotice(state: PolicyDraft, locale: PolicyLocale, text: PolicyText, resetPreview: () => void) {
  const { draft, reasons, setDraft } = state
  const [requestedReason, setEditedReason] = useState<PolicyReason>('device_limit')
  const editedReason = activePolicyReason(reasons, requestedReason)
  const selectedNotice = getNotice(draft, editedReason, locale.language)
  return {
    editedReason, setEditedReason, selectedNotice,
    fillNotice: () => fillPolicyNotice(setDraft, editedReason, locale.language, text),
    deleteTranslation: () => setDraft(current => withoutTranslation(current, editedReason, locale.language)),
    changeNotice: (field: 'title' | 'lines', value: string) => changePolicyNotice(setDraft, editedReason, locale, resetPreview, field, value),
  }
}

export function useResponsePolicyEditor(urlLanguage: PolicyLanguage) {
  const text = usePolicyText()
  const permissions = usePolicyPermission()
  const locale = usePolicyLanguage(urlLanguage)
  const state = usePolicyDraft(text.t)
  const preview = usePolicyPreview(state, locale.language, permissions.canRead, text.tc)
  const storage = usePolicyStorage(state, permissions, preview.resetPreview, text.tc)
  const notice = usePolicyNotice(state, locale, text, preview.resetPreview)
  const external = useExternalCodes(state, text.tc)
  return {
    tc: text.tc, describeReason: text.describeReason, language: locale.language, changeLanguage: locale.changeLanguage,
    draft: state.draft, validation: state.validation, reasons: state.reasons,
    ...permissions, ...storage, ...ruleEdits(state.setDraft, preview.resetPreview, text.tc), ...notice, ...external, ...preview,
  }
}

export type ResponsePolicyEditorModel = ReturnType<typeof useResponsePolicyEditor>

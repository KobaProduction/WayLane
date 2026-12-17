import { useMemo, useState } from 'react'
import type { TFunction } from 'i18next'
import type { SubscriptionAccessSnapshot, CommercialAccessWebhookSettings, DeviceEventSettings } from './subscription-access-contract'
import { validateCommercialAccessWebhookFields, validateWebhookFields } from './subscription-device-contract'

export type WebhookKind = 'commercial_access' | 'device_events'
export type WebhookRow = {
  key: WebhookKind
  title: string
  enabled: boolean
  url: string
  timeout: number | null
  summary: string
}

type EditorDraft = {
  enabled: boolean
  webhook_url: string
  timeout_seconds?: number
  allow_private_network: boolean
}
export interface WebhookAccessProps {
  draft: SubscriptionAccessSnapshot
  setDraft: (update: (value: SubscriptionAccessSnapshot) => SubscriptionAccessSnapshot) => void
}

function webhookRows(draft: SubscriptionAccessSnapshot, t: TFunction): WebhookRow[] {
  if (!draft) return []
  const commercial = draft.config.commercial_access_webhook
  const device = draft.config.device_events
  return [
    { key: 'commercial_access', title: t('subscriptionAccess.ui.webhooks.commercialTitle'), enabled: commercial.enabled,
      url: commercial.webhook_url ?? '', timeout: commercial.timeout_seconds, summary: t('subscriptionAccess.ui.webhooks.commercialDescription') },
    { key: 'device_events', title: t('subscriptionAccess.ui.webhooks.deviceTitle'), enabled: device.webhook_enabled,
      url: device.webhook_url ?? '', timeout: null, summary: t('subscriptionAccess.ui.webhooks.deviceDescription') },
  ]
}

function buildEditorDraft(config: SubscriptionAccessSnapshot['config'], kind: WebhookKind): EditorDraft {
  if (kind === 'commercial_access') {
    const current = config.commercial_access_webhook
    return { enabled: current.enabled, webhook_url: current.webhook_url ?? '', timeout_seconds: current.timeout_seconds,
      allow_private_network: current.allow_private_network }
  }
  const current = config.device_events
  return { enabled: current.webhook_enabled, webhook_url: current.webhook_url ?? '',
    allow_private_network: current.allow_private_network ?? false }
}

function useWebhookEditorState() {
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingKind, setEditingKind] = useState<WebhookKind | null>(null)
  const [detailRow, setDetailRow] = useState<WebhookRow | null>(null)
  const [editorDraft, setEditorDraft] = useState<EditorDraft | null>(null)
  const [editorError, setEditorError] = useState('')
  return { editorOpen, setEditorOpen, editingKind, setEditingKind, detailRow, setDetailRow, editorDraft, setEditorDraft, editorError, setEditorError }
}

type WebhookEditorState = ReturnType<typeof useWebhookEditorState>

function webhookOpenHandler({ draft }: WebhookAccessProps, canUpdate: boolean, state: WebhookEditorState) {
  return (kind: WebhookKind) => {
    if (!draft || !canUpdate) return
    state.setEditorDraft(buildEditorDraft(draft.config, kind))
    state.setEditingKind(kind)
    state.setEditorError('')
    state.setDetailRow(null)
    state.setEditorOpen(true)
  }
}

function commercialChange(draft: EditorDraft, t: TFunction) {
  const patch: CommercialAccessWebhookSettings = {
    enabled: draft.enabled, webhook_url: draft.webhook_url.trim() || null,
    timeout_seconds: Number(draft.timeout_seconds ?? 4), allow_private_network: draft.allow_private_network,
  }
  const problems = validateCommercialAccessWebhookFields(patch, (key, fallback) => t(`subscriptionDeviceEvents.ui.${key}`, { defaultValue: fallback }))
  return {
    problems,
    apply: (current: SubscriptionAccessSnapshot) => current ? { ...current, config: {
      ...current.config, commercial_access_webhook: { ...current.config.commercial_access_webhook, ...patch },
    } } : current,
  }
}

function deviceEventChange(draft: EditorDraft, t: TFunction) {
  const patch: DeviceEventSettings = {
    webhook_enabled: draft.enabled, webhook_url: draft.webhook_url.trim() || null, allow_private_network: draft.allow_private_network,
  }
  const problems = validateWebhookFields(patch, (key, fallback) => t(`subscriptionDeviceEvents.ui.${key}`, { defaultValue: fallback }))
  return {
    problems,
    apply: (current: SubscriptionAccessSnapshot) => current ? { ...current, config: {
      ...current.config, device_events: { ...current.config.device_events, ...patch },
    } } : current,
  }
}

function webhookSaveHandler({ draft, setDraft }: WebhookAccessProps, state: WebhookEditorState, t: TFunction) {
  return () => {
    const { editorDraft, editingKind } = state
    if (!editingKind || !editorDraft || !draft) return
    const update = editingKind === 'commercial_access' ? commercialChange(editorDraft, t) : deviceEventChange(editorDraft, t)
    if (update.problems.length) {
      state.setEditorError(update.problems.join(' '))
      return
    }
    setDraft(update.apply)
    state.setEditorOpen(false)
  }
}

export function useDeviceWebhookEditor(props: WebhookAccessProps, canUpdate: boolean, t: TFunction) {
  const { draft } = props
  const rows = useMemo(() => webhookRows(draft, t), [draft, t])
  const state = useWebhookEditorState()
  return { ...state, rows, openEdit: webhookOpenHandler(props, canUpdate, state), saveWebhookDraft: webhookSaveHandler(props, state, t) }
}

export type DeviceWebhookEditor = ReturnType<typeof useDeviceWebhookEditor>

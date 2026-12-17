import type { SubscriptionAccessSnapshot } from './subscription-access-contract'
import type { PolicyLanguage, PolicyReason, Translations } from './response-policy-contract'

import type { ResponsePolicy } from './response-policy-contract'

// Only split a known catch-all. Never guess which subset of an arbitrary
// Python expression belongs to a client. Keep ordered rules intact.
function stageHapp(config: SubscriptionAccessSnapshot['config']) {
  const { rules } = config
  const fallback = rules.findIndex(r => ['^.*', '.*', '^.*$'].includes(r.pattern))
  const exists = rules.some(r => r.name === 'Happ' || /happ|\[hh\]app|\[hh\]\[aa\]/i.test(r.pattern))
  if (config.client_editor_version !== 2 && fallback >= 0 && !exists) {
    rules.splice(fallback, 0, {
      ...structuredClone(rules[fallback]), name: 'Happ',
      pattern: '^[Hh][Aa][Pp][Pp](?:$|[ /;()_-]|[0-9])', patterns: [],
    })
  }
  config.client_editor_version = 2
}

function oldNoticeTranslations(messages: ResponsePolicy['notices'][string]) {
  const translations: Translations = {}
  for (const [code, message] of Object.entries(messages)) {
    if (message) translations[code as PolicyLanguage] = { ...message, text: Array.from(message.title).slice(0, 200).join('') }
  }
  return translations
}

function migrateNoticePresets(policy: ResponsePolicy) {
  for (const [id, messages] of Object.entries(policy.notices)) {
    const translations = oldNoticeTranslations(messages)
    policy.presets ??= {}
    const previous = policy.presets[id]
    for (const [code, fields] of Object.entries(previous?.translations ?? {})) {
      const language = code as PolicyLanguage
      translations[language] = { ...translations[language], ...Object.fromEntries(Object.entries(fields ?? {}).filter(([, v]) => v != null)) }
    }
    policy.presets[id] = { name: previous?.name || id, base: id as PolicyReason, translations }
  }
  policy.notices = {}
}

export function editorSnapshot(snapshot: SubscriptionAccessSnapshot) {
  const draft = structuredClone(snapshot)
  stageHapp(draft.config)
  migrateNoticePresets(draft.config.response_policy)
  return draft
}

export function changedFields(original: unknown, current: unknown, path = ''): string[] {
  if (JSON.stringify(original) === JSON.stringify(current)) return []
  if (original && current && typeof original === 'object' && typeof current === 'object') {
    const a = original as Record<string, unknown>,
      b = current as Record<string, unknown>
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key => changedFields(a[key], b[key], path ? path + '.' + key : key))
  }
  return [path]
}

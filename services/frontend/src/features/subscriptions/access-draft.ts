import type { SubscriptionAccessSnapshot } from './subscription-access-contract'
import type { PolicyLanguage, PolicyReason, Translations } from './response-policy-contract'

// Only split a known catch-all. Never guess which subset of an arbitrary
// Python expression belongs to a client. Keep ordered rules intact.
export function editorSnapshot(snapshot: SubscriptionAccessSnapshot) {
  const draft = structuredClone(snapshot)
  const { rules, response_policy: policy } = draft.config
  const fallback = rules.findIndex(r => ['^.*', '.*', '^.*$'].includes(r.pattern))
  if (draft.config.client_editor_version !== 2 && fallback >= 0 && !rules.some(r => r.name === 'Happ' || /happ|\[hh\]app|\[hh\]\[aa\]/i.test(r.pattern))) {
    rules.splice(fallback, 0, {
      ...structuredClone(rules[fallback]),
      name: 'Happ',
      pattern: '^[Hh][Aa][Pp][Pp](?:$|[ /;()_-]|[0-9])',
      patterns: [],
    })
  }
  draft.config.client_editor_version = 2
  for (const [id, messages] of Object.entries(policy.notices)) {
    const translations: Translations = {}
    for (const [code, message] of Object.entries(messages)) {
      if (message) translations[code as PolicyLanguage] = { ...message, text: Array.from(message.title).slice(0, 200).join('') }
    }
    policy.presets ??= {}
    const previous = policy.presets[id]
    for (const [code, fields] of Object.entries(previous?.translations ?? {})) {
      const language = code as PolicyLanguage
      translations[language] = { ...translations[language], ...Object.fromEntries(Object.entries(fields ?? {}).filter(([, v]) => v != null)) }
    }
    policy.presets[id] = { name: previous?.name || id, base: id as PolicyReason, translations }
  }
  policy.notices = {}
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

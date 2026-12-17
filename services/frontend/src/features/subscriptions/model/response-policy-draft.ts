import type { PolicyLanguage, PolicyReason, ResponsePolicy, ResponseRule } from './response-policy-contract'

// An external code can disappear after a refresh or an edit. Use the same
// fallback for the select, the notice editor and the actual preview payload.
export function activePolicyReason(reasons: readonly PolicyReason[], selected: PolicyReason): PolicyReason {
  return reasons.includes(selected) ? selected : 'device_limit'
}

export function moveResponseRule(rules: ResponseRule[], index: number, step: -1 | 1) {
  const target = index + step
  if (!rules[index] || !rules[target]) return rules
  const next = [...rules]
  next[index] = rules[target]
  next[target] = rules[index]
  return next
}

export function withoutTranslation(policy: ResponsePolicy, reason: PolicyReason, language: PolicyLanguage) {
  const notices = { ...policy.notices }
  const translations = { ...notices[reason] }
  delete translations[language]
  if (Object.keys(translations).length) notices[reason] = translations
  else delete notices[reason]
  return { ...policy, notices }
}

import type { SettingsSchema } from '@/shared/api/generated'

export type SettingsSection = 'general' | 'trafficAccounting' | 'subscriptions' | 'hwid' | 'webhook' | 'cleanup' | 'theme'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Form validation owns the nested values. Only project the requested section
// onto the generated API envelope; never forward another form's draft.
export function settingsMutation(section: SettingsSection, value: unknown): { data: SettingsSchema } | null {
  if (section === 'theme' || !isRecord(value)) return null
  const body = isRecord(value.data) ? value.data : value
  const key = section === 'subscriptions' ? 'subscription' : section
  if (key === 'subscription' || key === 'hwid' || key === 'general' || key === 'webhook') {
    if (!isRecord(body[key])) return null
    return { data: { [key]: body[key] } }
  }
  // Existing traffic and cleanup controls own their own endpoints.
  return null
}

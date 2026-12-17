import type { SettingsSchema } from '@/shared/api/generated'

export type SettingsSection = 'general' | 'trafficAccounting' | 'webhook' | 'cleanup' | 'theme'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Form validation owns the nested values. Only project the requested section
// onto the generated API envelope; never forward another form's draft.
export function settingsMutation(section: SettingsSection, value: unknown): { data: SettingsSchema } | null {
  if (section === 'theme' || !isRecord(value)) return null
  const body = isRecord(value.data) ? value.data : value
  if (section === 'general' || section === 'webhook') {
    if (!isRecord(body[section])) return null
    return { data: { [section]: body[section] } }
  }
  // Existing traffic and cleanup controls own their own endpoints.
  return null
}

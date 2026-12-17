import type { SubRule } from '@/shared/api/generated'
import { browserDisplayDefaults, normalizeCustomVariablesForPayload, type SubscriptionFormData, type SubscriptionFormInput } from './subscription-settings-schema'
import type { SubscriptionAccessSnapshot } from './subscription-access-contract'

type AccessConfig = SubscriptionAccessSnapshot['config']
type FormApplication = NonNullable<SubscriptionFormData['applications']>[number]

export const accessFormDefaults: SubscriptionFormInput = {
  url_prefix: '', update_interval: 24, support_url: '', profile_title: '', announce: '', announce_url: '',
  allow_browser_config: true, browser_display: { ...browserDisplayDefaults }, disable_sub_template: false,
  randomize_order: false, custom_variables: [], response_headers: {}, header_placement: 'header', rules: [], applications: [],
}

function storedHeaders(values?: Record<string, unknown> | null) {
  return Object.fromEntries(Object.entries(values || {}).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))
}

function readRule(rule: SubRule) {
  return { ...rule, pattern: rule.pattern, target: rule.target, response_headers: storedHeaders(rule.response_headers) }
}

function readAccessProfile(config: AccessConfig) {
  return {
    url_prefix: config?.url_prefix || '', update_interval: config?.update_interval || 24,
    support_url: config?.support_url || '', profile_title: config?.profile_title || '',
    announce: config?.announce || '', announce_url: config?.announce_url || '',
  }
}

export function toAccessFormValues(config: AccessConfig): SubscriptionFormInput {
  return {
    ...readAccessProfile(config),
    allow_browser_config: config?.allow_browser_config ?? true,
    browser_display: { ...browserDisplayDefaults, ...(config?.browser_display || {}) },
    disable_sub_template: config?.disable_sub_template ?? false, randomize_order: config?.randomize_order ?? false,
    custom_variables: config?.custom_variables || [], response_headers: storedHeaders(config?.response_headers),
    header_placement: config?.header_placement ?? 'header',
    rules: config?.rules?.map(readRule) || [], applications: config?.applications || [],
  }
}

function trimmedHeaders(values?: Record<string, string>) {
  const entries = Object.entries(values || {}).map(([key, value]) => [key.trim(), value.trim()] as const)
  return Object.fromEntries(entries.filter(([key, value]) => key && value))
}

function outgoingApp(app: FormApplication) {
  const downloadLinks = (app.download_links || [])
    .map(link => ({ name: link.name?.trim() || '', url: link.url?.trim() || '', language: link.language }))
    .filter(link => link.name && link.url)
  return {
    name: app.name?.trim() || '', icon_url: app.icon_url?.trim() || undefined, import_url: app.import_url?.trim() || undefined,
    description: app.description || {}, recommended: app.recommended || false,
    show_when_hwid_enabled: app.show_when_hwid_enabled || false, platform: app.platform, download_links: downloadLinks,
  }
}

function trimApplications(applications: SubscriptionFormData['applications']) {
  const recommended = new Set<string>()
  return (applications || []).map(outgoingApp).filter(app => app.name).map(app => {
    if (!app.recommended) return app
    const key = `${app.platform}:${app.show_when_hwid_enabled ? 'hwid' : 'standard'}`
    if (recommended.has(key)) return { ...app, recommended: false }
    recommended.add(key)
    return app
  })
}

export function subscriptionAccessPayload(data: SubscriptionFormData) {
  return {
    ...data, url_prefix: data.url_prefix?.trim() || undefined, support_url: data.support_url?.trim() || undefined,
    profile_title: data.profile_title?.trim() || undefined, announce: data.announce?.trim() || undefined,
    announce_url: data.announce_url?.trim() || undefined,
    custom_variables: normalizeCustomVariablesForPayload(data.custom_variables),
    response_headers: trimmedHeaders(data.response_headers),
    rules: (data.rules || []).map(rule => ({
      ...rule, pattern: rule.pattern.trim(), target: rule.target, response_headers: trimmedHeaders(rule.response_headers),
    })),
    applications: trimApplications(data.applications),
  }
}

const catchAllPatterns = ['.*', '^.*', '^.*$']
export const isCatchAllAccessPattern = (pattern: string): boolean => catchAllPatterns.includes(pattern)

export function findOverlappingAccessRules(rules: SubscriptionFormInput['rules']) {
  const patterns = (rules || []).flatMap((rule, index) => [rule.pattern, ...(rule.patterns ?? [])].map(pattern => ({ pattern, index })))
  return patterns.filter(({ pattern, index }, i) => patterns.slice(0, i).some(other =>
    other.index !== index && (other.pattern === pattern || isCatchAllAccessPattern(other.pattern)),
  ))
}

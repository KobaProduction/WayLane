import type { Subscription as SubscriptionSettings } from '@/shared/api/generated'
import { normalizeCustomVariablesForPayload } from '@/entities/subscription'
import type { SubscriptionFormData } from './subscription-settings-schema'

function displayHeaders(headers: Record<string, unknown> = {}) {
  return Object.fromEntries(
    Object.entries(headers ?? {}).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
  )
}

function cleanHeaders(headers?: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(headers ?? {})
      .map(([key, value]) => [key.trim(), value.trim()] as const)
      .filter(([key, value]) => key && value),
  )
}

function subscriptionProfileFields(source: SubscriptionSettings) {
  return {
    url_prefix: source.url_prefix || '',
    update_interval: source.update_interval || 24,
    support_url: source.support_url || '',
    profile_title: source.profile_title || '',
    announce: source.announce || '',
    announce_url: source.announce_url || '',
    allow_browser_config: source.allow_browser_config ?? true,
    disable_sub_template: source.disable_sub_template ?? false,
    randomize_order: source.randomize_order ?? false,
    custom_variables: source.custom_variables || [],
    response_headers: displayHeaders(source.response_headers),
    header_placement: source.header_placement ?? ('header' as const),
  }
}

function manualFormatDefaults(formats: SubscriptionSettings['manual_sub_request']) {
  return {
    links: formats?.links ?? true, links_base64: formats?.links_base64 ?? true,
    xray: formats?.xray ?? true, wireguard: formats?.wireguard ?? true,
    sing_box: formats?.sing_box ?? true, clash: formats?.clash ?? true,
    clash_meta: formats?.clash_meta ?? true, outline: formats?.outline ?? true,
  }
}

// The same mapping feeds the initial form, server updates and Cancel.
export function subscriptionFormValues(source: SubscriptionSettings = { rules: [] }) {
  return {
    ...subscriptionProfileFields(source),
    rules: source.rules?.map(rule => ({
      pattern: rule.pattern,
      target: rule.target,
      response_headers: displayHeaders(rule.response_headers),
    })) || [],
    applications: source.applications || [],
    manual_sub_request: manualFormatDefaults(source.manual_sub_request),
  }
}

type Application = NonNullable<SubscriptionFormData['applications']>[number]

function normalizeDownloadLinks(links: Application['download_links']) {
  return (links || [])
    .map(link => ({ name: link.name?.trim() || '', url: link.url?.trim() || '', language: link.language }))
    .filter(link => link.name && link.url)
}

function normalizeApplication(app: Application) {
  return {
    name: app.name?.trim() || '',
    icon_url: app.icon_url?.trim() || undefined,
    import_url: app.import_url?.trim() || undefined,
    description: app.description || {},
    recommended: app.recommended || false,
    show_when_hwid_enabled: app.show_when_hwid_enabled || false,
    platform: app.platform,
    download_links: normalizeDownloadLinks(app.download_links),
  }
}

function normalizeApplications(applications: SubscriptionFormData['applications']) {
  const rawApps = (applications ?? []).map(normalizeApplication).filter(app => app.name)
  const recommended = new Set<string>()
  return rawApps.map(app => {
    if (!app.recommended) return app
    const key = `${app.platform}:${app.show_when_hwid_enabled ? 'hwid' : 'standard'}`
    if (recommended.has(key)) return { ...app, recommended: false }
    recommended.add(key)
    return app
  })
}

export function subscriptionSettingsPayload(data: SubscriptionFormData) {
  return {
    subscription: {
      ...data,
      url_prefix: data.url_prefix?.trim() || undefined,
      support_url: data.support_url?.trim() || undefined,
      profile_title: data.profile_title?.trim() || undefined,
      announce: data.announce?.trim() || undefined,
      announce_url: data.announce_url?.trim() || undefined,
      custom_variables: normalizeCustomVariablesForPayload(data.custom_variables),
      response_headers: cleanHeaders(data.response_headers),
      rules: data.rules.map(rule => ({
        pattern: rule.pattern.trim(),
        target: rule.target,
        response_headers: cleanHeaders(rule.response_headers),
      })),
      applications: normalizeApplications(data.applications),
    },
  }
}

export interface DeviceEventSettings {
  webhook_enabled: boolean
  webhook_url: string | null
  allow_private_network?: boolean
}

export interface CommercialAccessWebhookSettings {
  enabled: boolean
  webhook_url: string | null
  timeout_seconds: number
  allow_private_network: boolean
}

export type SubscriptionIntegrations = {
  commercial_access_webhook: CommercialAccessWebhookSettings
  device_events: DeviceEventSettings
  edit_version: string
  signing_configured: boolean
}

export type FirewallTranslate = (key: string, defaultValue: string) => string
const defaultTranslation: FirewallTranslate = (_key, fallback) => fallback

/** The backend remains authoritative for destination safety and signing-secret requirements. */
function normalizedWebhookHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
}

function isLoopbackWebhookHost(host: string): boolean {
  if (host === 'localhost' || host === 'localhost.localdomain' || host.endsWith('.localhost') || host === '::1') {
    return true
  }
  const octets = host.split('.').map(Number)
  return octets.length === 4 &&
    octets.every(value => Number.isInteger(value) && value >= 0 && value <= 255) &&
    octets[0] === 127
}

function requiresPrivateNetworkPermission(host: string): boolean {
  // URL canonicalizes IPv6 literals before we classify single-label DNS names.
  if (host.includes(':')) return /^f[cd][0-9a-f]{2}:|^2001:db8:/.test(host)
  if (!host.includes('.') || ['.internal', '.local', '.lan', '.home', '.home.arpa', '.intranet'].some(
    suffix => host.endsWith(suffix),
  )) return true

  const octets = host.split('.').map(Number)
  if (octets.length === 4 &&
      octets.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) {
    const first = octets[0] ?? -1
    const second = octets[1] ?? -1
    return first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 100 && second >= 64 && second <= 127)
  }

  return false
}

function destinationPolicyProblem(url: URL, allowPrivate: boolean, t: FirewallTranslate): string | undefined {
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash) {
    return t('subscriptionDeviceEvents.ui.validation.urlFormat', 'Use HTTP(S) without credentials or fragments')
  }
  const host = normalizedWebhookHost(url.hostname)
  if (host === '::' || /^(fe[89ab][0-9a-f]|ff[0-9a-f]{2}):|^::ffff:/.test(host)) {
    return t('subscriptionDeviceEvents.ui.validation.urlInvalid', 'Invalid webhook URL')
  }
  if (isLoopbackWebhookHost(host)) return t('subscriptionDeviceEvents.ui.validation.loopbackProhibited', 'Loopback destinations are not allowed')
  const internal = requiresPrivateNetworkPermission(host)
  if (internal && !allowPrivate) {
    return t('subscriptionDeviceEvents.ui.validation.privateNetworkRequired', 'Private/internal destinations require explicit permission')
  }
  if (url.protocol === 'http:' && (!allowPrivate || !internal)) {
    return t('subscriptionDeviceEvents.ui.validation.httpRequiresPrivate', 'HTTP is allowed only for explicitly approved internal/private destinations')
  }
}

function destinationProblem(input: string | null, allowPrivate: boolean, t: FirewallTranslate): string | undefined {
  if (!input) return
  if (input.length > 2048) return t('subscriptionDeviceEvents.ui.validation.urlMax', 'Webhook URL: maximum 2048 characters')
  try {
    return destinationPolicyProblem(new URL(input), allowPrivate, t)
  } catch {
    return t('subscriptionDeviceEvents.ui.validation.urlInvalid', 'Invalid webhook URL')
  }
}

export function validateWebhookFields(
  settings: DeviceEventSettings,
  translate: FirewallTranslate = defaultTranslation,
): string[] {
  const { webhook_url: input } = settings
  const destination = destinationProblem(input, settings.allow_private_network ?? false, translate)
  const problems = typeof destination === 'undefined' ? [] : [destination]
  if (settings.webhook_enabled && !input) {
    problems.push(translate('subscriptionDeviceEvents.ui.validation.webhookRequired', 'A webhook destination is required'))
  }
  return problems
}

export function validateCommercialAccessWebhookFields(
  settings: CommercialAccessWebhookSettings,
  translate: FirewallTranslate = defaultTranslation,
): string[] {
  const { webhook_url: input, timeout_seconds: timeout } = settings
  const destination = destinationProblem(input, settings.allow_private_network, translate)
  const problems = typeof destination === 'undefined' ? [] : [destination]
  if (settings.enabled && !input) {
    problems.push(translate('subscriptionDeviceEvents.ui.validation.commercialWebhookRequired', 'A commercial access webhook URL is required'))
  }
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 10) {
    problems.push(translate('subscriptionDeviceEvents.ui.validation.timeoutRange', 'Timeout must be between 1 and 10 seconds'))
  }
  return problems
}

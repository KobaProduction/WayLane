import type { CommercialAccessWebhookSettings, DeviceEventSettings } from './subscription-access-contract'

export type DeviceEvent = {
  id: string
  event_type: string
  status: string
  attempts: number
  last_error: string | null
  next_attempt_at: string | null
  created_at: string
  delivered_at: string | null
}

export type DeviceEventSummary = Record<string, number>
export type FirewallTranslate = (key: string, defaultValue: string) => string
const defaultTranslation: FirewallTranslate = (_key, fallback) => fallback

/** The backend remains authoritative for destination safety and signing-secret requirements. */
function normalizedWebhookHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
}

function isLoopbackWebhookHost(hostname: string): boolean {
  const host = normalizedWebhookHost(hostname)
  if (host === 'localhost' || host === 'localhost.localdomain' || host.endsWith('.localhost') || host === '::1') {
    return true
  }
  const octets = host.split('.').map(Number)
  return octets.length === 4 &&
    octets.every(value => Number.isInteger(value) && value >= 0 && value <= 255) &&
    octets[0] === 127
}

function requiresPrivateNetworkPermission(hostname: string): boolean {
  const host = normalizedWebhookHost(hostname)
  if (!host) return false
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

  return host.includes(':') && (
    host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')
  )
}


function destinationPolicyProblem(url: URL, allowPrivate: boolean, t: FirewallTranslate): string | undefined {
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash) {
    return t('validation.urlFormat', 'Use HTTP(S) without credentials or fragments')
  }
  if (isLoopbackWebhookHost(url.hostname)) return t('validation.loopbackProhibited', 'Loopback destinations are not allowed')
  const internal = requiresPrivateNetworkPermission(url.hostname)
  if (internal && !allowPrivate) {
    return t('validation.privateNetworkRequired', 'Private/internal destinations require explicit permission')
  }
  if (url.protocol === 'http:' && (!allowPrivate || !internal)) {
    return t('validation.httpRequiresPrivate', 'HTTP is allowed only for explicitly approved internal/private destinations')
  }
}

function destinationProblem(input: string | null, allowPrivate: boolean, t: FirewallTranslate): string | undefined {
  if (!input) return
  if (input.length > 2048) return t('validation.urlMax', 'Webhook URL: maximum 2048 characters')
  try {
    return destinationPolicyProblem(new URL(input), allowPrivate, t)
  } catch {
    return t('validation.urlInvalid', 'Invalid webhook URL')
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
    problems.push(translate('validation.webhookRequired', 'A webhook destination is required'))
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
    problems.push(translate('validation.commercialWebhookRequired', 'A commercial access webhook URL is required'))
  }
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 10) {
    problems.push(translate('validation.timeoutRange', 'Timeout must be between 1 and 10 seconds'))
  }
  return problems
}

export function statusLabel(status: string): string {
  return ({
    pending: 'В очереди', sending: 'В обработке', failed: 'Ошибка — ожидает повтора',
    delivered: 'Доставлено', exhausted: 'Попытки исчерпаны',
  } as Record<string, string>)[status] ?? status
}

export function deviceEventLabel(kind: string): string {
  return ({
    'device.added': 'Устройство добавлено',
    'device.updated': 'Устройство обновлено',
    'device.limit_reached': 'Превышен лимит устройств',
    'device.removed': 'Устройство удалено',
    'device.reset': 'Список устройств сброшен',
  } as Record<string, string>)[kind] ?? kind
}

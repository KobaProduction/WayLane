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


export function validateWebhookFields(
  settings: DeviceEventSettings,
  translate: FirewallTranslate = defaultTranslation,
): string[] {
  const problems: string[] = []
  const input = settings.webhook_url
  if (input) {
    if (input.length > 2048) {
      problems.push(translate('validation.urlMax', 'Webhook URL: maximum 2048 characters'))
    } else {
      try {
        const url = new URL(input)
        if (!['https:', 'http:'].includes(url.protocol) || !url.hostname ||
            url.username || url.password || url.hash) {
          problems.push(translate('validation.urlFormat', 'Use HTTP(S) without credentials or fragments'))
        } else if (isLoopbackWebhookHost(url.hostname)) {
          problems.push(translate('validation.loopbackProhibited', 'Loopback destinations are not allowed'))
        } else {
          const allowPrivate = settings.allow_private_network ?? false
          const internalDestination = requiresPrivateNetworkPermission(url.hostname)
          if (internalDestination && !allowPrivate) {
            problems.push(translate('validation.privateNetworkRequired', 'Private/internal destinations require explicit permission'))
          } else if (url.protocol === 'http:' && (!allowPrivate || !internalDestination)) {
            problems.push(translate('validation.httpRequiresPrivate', 'HTTP is allowed only for explicitly approved internal/private destinations'))
          }
        }
      } catch {
        problems.push(translate('validation.urlInvalid', 'Invalid webhook URL'))
      }
    }
  }
  if (settings.webhook_enabled && !input) {
    problems.push(translate('validation.webhookRequired', 'A webhook destination is required'))
  }
  return problems
}

export function validateCommercialAccessWebhookFields(
  settings: CommercialAccessWebhookSettings,
  translate: FirewallTranslate = defaultTranslation,
): string[] {
  const problems: string[] = []
  const input = settings.webhook_url
  if (input) {
    if (input.length > 2048) {
      problems.push(translate('validation.urlMax', 'Webhook URL: maximum 2048 characters'))
    } else {
      try {
        const url = new URL(input)
        if (!['https:', 'http:'].includes(url.protocol) || !url.hostname ||
            url.username || url.password || url.hash) {
          problems.push(translate('validation.urlFormat', 'Use HTTP(S) without credentials or fragments'))
        } else if (isLoopbackWebhookHost(url.hostname)) {
          problems.push(translate('validation.loopbackProhibited', 'Loopback destinations are not allowed'))
        } else {
          const allowPrivate = settings.allow_private_network
          const internalDestination = requiresPrivateNetworkPermission(url.hostname)
          if (internalDestination && !allowPrivate) {
            problems.push(translate('validation.privateNetworkRequired', 'Private/internal destinations require explicit permission'))
          } else if (url.protocol === 'http:' && (!allowPrivate || !internalDestination)) {
            problems.push(translate('validation.httpRequiresPrivate', 'HTTP is allowed only for explicitly approved internal/private destinations'))
          }
        }
      } catch {
        problems.push(translate('validation.urlInvalid', 'Invalid webhook URL'))
      }
    }
  }
  if (settings.enabled && !input) {
    problems.push(translate('validation.commercialWebhookRequired', 'A commercial access webhook URL is required'))
  }
  if (!Number.isInteger(settings.timeout_seconds) ||
      settings.timeout_seconds < 1 || settings.timeout_seconds > 10) {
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

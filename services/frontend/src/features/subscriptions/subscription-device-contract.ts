import type { DeviceEventSettings } from './subscription-access-contract'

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

/** The backend also enforces SSRF and signing-secret requirements. */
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

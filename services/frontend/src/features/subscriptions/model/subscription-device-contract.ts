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
export function statusLabel(status: string): string {
  return ({
    pending: 'В очереди', sending: 'В обработке', failed: 'Ошибка — ожидает повтора',
    delivered: 'Доставлено', exhausted: 'Попытки исчерпаны', cancelled: 'Отменено',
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

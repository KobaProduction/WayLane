import type { NodeControlEvent } from './node-event-table'
export type { NodeControlEvent } from './node-event-table'

const titles: Record<string, string> = {
  connected: 'WSS-соединение зарегистрировано',
  disconnected: 'Отключение WSS зарегистрировано',
  approved: 'Регистрация Node подтверждена',
  revoked: 'Регистрация Node отозвана',
  desired_queued: 'Команда поставлена в очередь',
  xray_result: 'Node сообщила результат Xray',
  awg_result: 'Node сообщила результат AWG',
  node_error: 'Сообщение об ошибке Node',
}

export function nodeControlEventTitle(kind: string): string {
  return titles[kind] ?? 'Событие управления Node'
}

export function mostRecentConnectionEvent(events: readonly NodeControlEvent[]): NodeControlEvent | null {
  return events.find(event => event.kind === 'connected' || event.kind === 'disconnected') ?? null
}

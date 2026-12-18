export type TlsRotationResult = {
  revision: number
  agent_count: number
  bound_agent_count: number
  deferred_agent_count: number
  dependent_block_count: number
  dependent_blocks_runtime_state: 'not_queued'
}

export function tlsRotationNotice(result: TlsRotationResult) {
  const saved = `Сертификат сохранён, ревизия ${result.revision}.`
  const delivery = result.bound_agent_count
    ? `Привязано узлов: ${result.bound_agent_count}; в очереди: ${result.agent_count}; отложено: ${result.deferred_agent_count}.`
    : 'Нет привязок Xray на автономных узлах.'
  const blocks = result.dependent_block_count
    ? `Зависимых блоков: ${result.dependent_block_count}. Их применение не поставлено в очередь.` : ''
  return [saved, delivery, blocks, result.agent_count ? 'Установка и TLS-рукопожатие ещё не подтверждены.' : ''].filter(Boolean).join(' ')
}

export type TlsRotationResult = {
  revision: number
  agent_count: number
  bound_agent_count: number
  deferred_agent_count: number
  dependent_block_count: number
}

export function tlsRotationNotice(result: TlsRotationResult) {
  const saved = `Сертификат сохранён, ревизия ${result.revision}.`
  if (!result.bound_agent_count) return saved
  const delivery = `В очереди на обновление ядер — ${result.agent_count}.`
  const deferred = result.deferred_agent_count ? ` Отложено — ${result.deferred_agent_count}.` : ''
  return `${saved} ${delivery}${deferred}`
}

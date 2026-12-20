import { subscribeToEvents } from '@/shared/api/server-events'

export type RuntimeTarget = { engine: string; generation: number }
export const runtimeKeys = {
  change: (uuid: string) => ['change-core', uuid] as const,
  power: (uuid?: string) => ['runtime-power', uuid] as const,
  progress: (uuid: string) => ['power-progress', uuid] as const,
  operation: (uuid: string) => ['core-switch', uuid] as const,
}

export function runtimeStage<T extends string>(data: unknown, target: RuntimeTarget | undefined, stages: readonly T[]) {
  if (!target || !data || typeof data !== 'object') return
  const event = data as Record<string, unknown>
  if (event.engine !== target.engine || event.generation !== target.generation) return
  return event.stage === 'changed' ? 'changed' : stages.find(stage => stage === event.stage)
}

function notification() {
  let wake: (() => void) | undefined
  let pending = false
  function notify() { pending = true; wake?.() }
  function wait(timeout: number) {
    return new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); pending = false; wake = undefined; resolve() }
      const timer = setTimeout(finish, timeout)
      wake = finish
      if (pending) finish()
    })
  }
  return { wait, notify }
}

export function followRuntime(base: string, receive: (value: unknown) => boolean) {
  const connected = notification()
  const changed = notification()
  const ready = () => { connected.notify(); changed.notify() }
  const close = subscribeToEvents({
    path: base + '/runtime/progress/stream',
    events: ['core.progress', 'core.ready', 'keepalive'],
    disconnected: ready,
    receive(type, value) {
      if (type === 'core.ready') ready()
      else if (type === 'core.progress' && receive(value)) changed.notify()
    },
  })
  return { close, ready: () => connected.wait(3000), wait: () => changed.wait(15000) }
}

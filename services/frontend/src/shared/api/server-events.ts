import { EventSource } from 'eventsource'
import { getAuthToken } from '@/shared/lib/authStorage'

type Subscription = {
  path: string
  events: string[]
  receive: (type: string, value: unknown) => void
  disconnected: () => void
}

function openStream(path: string, token: string) {
  const base = (import.meta.env.VITE_BASE_API || '').replace(/\/$/, '')
  return new EventSource(new URL(base + path, window.location.origin), {
    fetch: (url, options) => fetch(url, {
      ...options, redirect: 'error', cache: 'no-store',
      headers: { ...options.headers, Authorization: 'Bearer ' + token },
    }),
  })
}

// All streams start with a fresh snapshot after reconnect. A stalled transport
// must invalidate the observation, even if the browser never reports EOF.
class ServerEvents {
  private stream?: EventSource
  private timer?: number
  private delay = 1000
  private readonly token = getAuthToken()

  constructor(private readonly subscription: Subscription) {}

  connect = () => {
    if (!this.token || getAuthToken() !== this.token) return
    const source = openStream(this.subscription.path, this.token)
    this.stream = source
    for (const type of this.subscription.events) {
      source.addEventListener(type, event => {
        if (source === this.stream) this.message(type, event.data)
      })
    }
    source.onerror = error => {
      if (source === this.stream) this.lost(error.code)
    }
    this.watch()
  }

  private watch() {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.lost(), 45_000)
  }

  private message(type: string, data: string) {
    if (getAuthToken() !== this.token) return this.lost(401)
    try {
      this.subscription.receive(type, JSON.parse(data))
      if (!this.stream) return
      this.delay = 1000
      this.watch()
    } catch {
      this.lost()
    }
  }

  private lost(status?: number) {
    this.close()
    this.subscription.disconnected()
    if (status === 401 || status === 403) return
    this.timer = window.setTimeout(this.connect, this.delay)
    this.delay = Math.min(30_000, this.delay * 2)
  }

  close = () => {
    window.clearTimeout(this.timer)
    this.stream?.close()
    this.stream = undefined
  }
}

export function subscribeToEvents(subscription: Subscription) {
  const events = new ServerEvents(subscription)
  events.connect()
  return events.close
}

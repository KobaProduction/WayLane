import { useState, useEffect, useRef, useMemo, type RefObject } from 'react'
import { useWebSocket } from 'react-use-websocket/dist/lib/use-websocket'
import debounce from 'lodash.debounce'
import { getAuthToken } from '@/shared/lib/authStorage'

export const MAX_NUMBER_OF_LOGS = 500

const joinPaths = (paths: string[]) => {
  return paths
    .map(path => path.replace(/(^\/+|\/+$)/g, '')) // Remove leading and trailing slashes
    .join('/')
}

const getWebsocketUrl = (nodeID: string) => {
  try {
    const configuredBaseApi = import.meta.env.VITE_BASE_API
    if (!configuredBaseApi) return null

    const baseURL = new URL(configuredBaseApi.startsWith('/') ? window.location.origin + configuredBaseApi : configuredBaseApi)

    return (baseURL.protocol === 'https:' ? 'wss://' : 'ws://') + joinPaths([baseURL.host + baseURL.pathname, !nodeID ? 'core/logs' : `/node/${nodeID}/logs`]) + '?interval=1&token=' + getAuthToken()
  } catch (e) {
    console.error('Unable to generate websocket url')
    console.error(e)
    return null
  }
}


type LogItem = { id: string; text: string }
type LogViewport = RefObject<HTMLDivElement | null>

const levelClasses = new Map([
  ['Warning', 'font-bold text-yellow-600'], ['Info', 'font-bold text-green-600'],
  ['Debug', 'font-bold text-blue-600'], ['Error', 'font-bold text-red-600'], ['Critical', 'font-bold text-red-800'],
])

function formatLogMessage(text: string): LogItem[] {
  return text.split('\n').filter(line => line.trim() !== '').map(text => ({ id: crypto.randomUUID(), text }))
}

function scrollToNewest(current: LogViewport) {
  const panel = current.current
  if (panel) panel.scrollTo({ top: panel.scrollHeight, behavior: 'smooth' })
}

function useCatalogLogMessages(viewport: LogViewport) {
  const [logs, setLogs] = useState<LogItem[]>([])
  const scroll = useMemo(() => debounce(() => scrollToNewest(viewport), 300), [viewport])
  useEffect(() => () => scroll.cancel(), [scroll])
  useWebSocket(getWebsocketUrl(''), {
    onMessage: event => {
      if (typeof event.data !== 'string') return
      const newLogs = formatLogMessage(event.data)
      setLogs(previous => [...previous, ...newLogs].slice(-MAX_NUMBER_OF_LOGS))
      scroll()
    },
    shouldReconnect: () => true,
    reconnectAttempts: 10,
    reconnectInterval: 1000,
  })
  return logs
}

function CatalogLogRow({ text }: { text: string }) {
  const parts = text.split(/(Warning|Info|Debug|Error|Critical)/gi)
  return <div className="flex items-start space-x-4">
    <div className="flex items-start space-x-4">
      <span>{parts.map((part, index) => {
        const color = levelClasses.get(part)
        return color ? <span key={index} className={color}>{part}</span> : part
      })}</span>
    </div>
  </div>
}

export default function Logs({ className }: { className?: string }) {
  const logsDiv = useRef<HTMLDivElement | null>(null)
  const logs = useCatalogLogMessages(logsDiv)
  return (
    <div ref={logsDiv} className="h-[400px] space-y-2 overflow-auto rounded-lg border p-4 font-mono text-sm">
      <div className={`w-full rounded-lg p-4 font-mono text-sm ${className}`}>
        <div className="space-y-1">
          {logs.map(log => <CatalogLogRow key={log.id} text={log.text} />)}
        </div>
      </div>
    </div>
  )
}

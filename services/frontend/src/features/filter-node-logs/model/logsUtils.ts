export type LogType = 'error' | 'warning' | 'info' | 'debug'
export type LogVariant = 'red' | 'yellow' | 'blue' | 'orange'

export interface LogLine {
  id: string
  rawTimestamp: string | null
  timestamp: Date | null
  type: LogType
  message: string
}

interface LogStyle {
  type: LogType
  variant: LogVariant
  color: string
}

const LOG_STYLES: Record<LogType, LogStyle> = {
  error: {
    type: 'error',
    variant: 'red',
    color: 'bg-red-500/40',
  },
  warning: {
    type: 'warning',
    variant: 'orange',
    color: 'bg-orange-500/40',
  },
  info: {
    type: 'info',
    variant: 'blue',
    color: 'bg-blue-600/40',
  },
  debug: {
    type: 'debug',
    variant: 'yellow',
    color: 'bg-yellow-500/40',
  },
} as const

let logSeq = 0

function nextLogId(): string {
  logSeq += 1
  return String(logSeq)
}

export function appendTrim<T>(prev: T[], next: T[], max: number): T[] {
  if (next.length === 0) return prev
  const total = prev.length + next.length
  if (total <= max) return prev.length === 0 ? next : prev.concat(next)
  return prev.concat(next).slice(-max)
}

const logPattern = /^(?:(\d+)\s+)?(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z|\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} UTC)?\s*(.*)$/

function parseLogTimestamp(timestamp: string | undefined): Date | null {
  if (!timestamp) return null
  try {
    const utc = timestamp.includes('/') ? timestamp + 'Z' : timestamp.replace(' UTC', 'Z')
    const date = new Date(utc)
    return Number.isNaN(date.getTime()) ? null : date
  } catch {
    return null
  }
}

function logText(message: string) {
  return message.trim()
    .replace(/^\[(Debug|Info|Warn|Warning|Error)\]\s*/i, '')
    .replace(/^(Debug|Info|Warn|Warning|Error):\s*/i, '')
}

function parseLogLine(line: string): LogLine | null {
  const match = line.match(logPattern)
  if (!match) return null
  const [, , timestamp, message] = match
  if (!message?.trim()) return null
  return {
    id: nextLogId(),
    rawTimestamp: timestamp ?? null,
    timestamp: parseLogTimestamp(timestamp),
    type: getLogType(message).type,
    message: logText(message),
  }
}

export function parseLogs(logString: string): LogLine[] {
  return logString.split('\n').map(line => line.trim()).filter(Boolean)
    .map(parseLogLine).filter((line): line is LogLine => line !== null)
}

const severities: readonly [LogType, RegExp][] = [
  ['error', /\[error\]|^\s*(error|fatal)\b/i],
  ['warning', /\[warning\]|\[warn\]|^\s*(warning|warn)\b/i],
  ['info', /\[info\]|^\s*info\b/i],
  ['debug', /\[debug\]|^\s*debug\b/i],
]

// The first matching severity wins; unclassified lines are informational.
export function getLogType(message: string): LogStyle {
  const match = severities.find(([, pattern]) => pattern.test(message))
  return LOG_STYLES[match?.[0] ?? 'info']
}

export const getLogStyle = (type: LogType): LogStyle => LOG_STYLES[type]


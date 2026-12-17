export type ParsedInput<T> = { ok: true; value: T } | { ok: false }
export type StreamFieldIssue = { field: string; code: string; severity: 'error' | 'warning' | 'info'; message: string }

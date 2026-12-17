export type ReloadGrace = { mode: 'default' | 'explicit'; seconds: number } | { mode: 'unsupported' }
export type RuntimeControls = { reload_grace: ReloadGrace; certificate_names: string[]; other_certificates: number }
export type ReloadGraceChange = { operation: 'reload_grace'; seconds: number | null }
type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : null
}

function seconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 86400
}

export function parseSeconds(input: string): number | undefined {
  if (!/^(?:0|[1-9]\d{0,4})$/.test(input)) return undefined
  const parsed = Number(input)
  return seconds(parsed) ? parsed : undefined
}

function reloadView(raw: unknown): ReloadGrace | null {
  const view = object(raw)
  if (view?.mode === 'unsupported') return { mode: 'unsupported' }
  if (view?.mode === 'default' && view.seconds === 300) return { mode: 'default', seconds: 300 }
  if (view?.mode === 'explicit' && seconds(view.seconds)) return { mode: 'explicit', seconds: view.seconds }
  return null
}

function safeNames(raw: unknown): raw is string[] {
  return Array.isArray(raw) && raw.every(name => typeof name === 'string' && /^[a-z\d][a-z\d_.-]{0,127}$/i.test(name))
}

export function readRuntimeControls(raw: unknown, revision: number): RuntimeControls | null {
  const response = object(raw)
  if (!response || response.revision !== revision) return null
  const controls = object(response.controls)
  const reload = reloadView(controls?.reload_grace)
  const other = controls?.other_certificates
  if (!reload || !safeNames(controls?.certificate_names) || typeof other !== 'number' || !Number.isSafeInteger(other) || other < 0) return null
  return { reload_grace: reload, certificate_names: controls.certificate_names, other_certificates: other }
}

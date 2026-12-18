export type XrayCommand = 'deploy' | 'update' | 'restart' | 'stop' | 'reconfigure'

export function hasXrayGeneration(generation: number | undefined): generation is number {
  return Boolean(generation)
}

function requireXrayGeneration(generation: number | undefined): number {
  if (!hasXrayGeneration(generation)) throw new Error('Сначала обновите статус Xray')
  return generation
}

function needsXrayDocument(action: XrayCommand) {
  return action === 'deploy' || action === 'update' || action === 'reconfigure'
}

function xrayDocument(action: XrayCommand, raw: string): Record<string, unknown> | undefined {
  if (!needsXrayDocument(action) || !raw.trim()) return undefined
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Требуется объект JSON')
  return value as Record<string, unknown>
}

export type XrayCommandDraft = Readonly<{
  action: XrayCommand
  version?: string
  region: string
  config: string
  generation?: number
}>

type XrayCommandBody = {
  action: XrayCommand
  image_version?: string
  region: string | null
  config?: Record<string, unknown>
  expected_generation?: number
}

export function nodeXrayCommandBody(draft: XrayCommandDraft): XrayCommandBody {
  const { action, version, region, config, generation } = draft
  const payload: XrayCommandBody = { action, region: region.trim() || null }
  if (version?.trim()) payload.image_version = version.trim()
  if (action === 'reconfigure') payload.expected_generation = requireXrayGeneration(generation)
  const document = xrayDocument(action, config)
  if (document) payload.config = document
  return payload
}

function inboundUsers(value: string) {
  const users: unknown = JSON.parse(value)
  if (!Array.isArray(users) || users.some(user => !user || typeof user !== 'object' || Array.isArray(user))) {
    throw new Error('Нужен JSON-массив пользователей')
  }
  return users
}

export function nodeXrayInboundUserReplacement(tag: string, source: string, generation: number | undefined) {
  const expected_generation = requireXrayGeneration(generation)
  const users = inboundUsers(source)
  const inboundTag = tag.trim()
  if (!inboundTag) throw new Error('Укажите tag inbound')
  return { inboundTag, body: { expected_generation, users } }
}

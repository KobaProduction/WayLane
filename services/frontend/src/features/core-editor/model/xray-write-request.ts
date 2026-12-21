import { numericCoreWriteFence } from '@/entities/core-config'

type DocumentFields = { excludeInboundTags: string[]; fallbacksInboundTags: string[] }

export function xrayWriteRequest(id: number | null, revision: number | null, fields: DocumentFields,
  name: string, config: Record<string, unknown>) {
  const fence = numericCoreWriteFence(id === null, revision)
  if (fence === null) return null
  const data = {
    name, type: 'xray' as const, config, ...fence,
    exclude_inbound_tags: fields.excludeInboundTags,
    fallbacks_inbound_tags: fields.fallbacksInboundTags,
  }
  return id === null ? { data } : { coreId: id, data, params: { restart_nodes: false } }
}

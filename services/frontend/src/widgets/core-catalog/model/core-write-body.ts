import type { CoreConfigFormValues } from '@/entities/core-config'
import type { CoreCreate } from '@/shared/api/generated'

export function coreWriteBody(values: CoreConfigFormValues, config: unknown): CoreCreate {
  const type = values.type ?? 'xray'
  return {
    name: values.name.trim(),
    type,
    config: config as CoreCreate['config'],
    fallbacks_inbound_tags: type === 'wg' ? [] : values.fallback_id || [],
    exclude_inbound_tags: type === 'wg' ? [] : values.excluded_inbound_ids || [],
  }
}

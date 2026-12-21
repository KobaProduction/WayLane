import { isPlainObject } from './stream-form-fields'

type ProjectedTarget = { target_index: number; fields: Record<string, unknown> }

export function isProjectedTarget(value: unknown, index: number): value is ProjectedTarget {
  return isPlainObject(value) && value.target_index === index &&
    Object.keys(value).length === 2 && isPlainObject(value.fields)
}

export function isTargetCollection(key: string) {
  return key === 'reality_targets' || key === 'tls_targets' || key === 'sni_targets'
}

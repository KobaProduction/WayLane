import type { CoreKind } from '@waylane/core-kit'
import type { CoreResponse } from '@/shared/api/generated'

export function apiCoreTypeToKind(type: CoreResponse['type'] | undefined): CoreKind {
  if (type === 'wg') return 'wg'
  return 'xray'
}

export function isSupportedCoreEditorKind(type: CoreResponse['type'] | undefined): boolean {
  return type === 'wg' || type === 'xray' || type == null || type === undefined
}

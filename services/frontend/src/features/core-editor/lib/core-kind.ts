import { numericCoreEngine } from '@/entities/core-config'
import type { CoreResponse } from '@/shared/api/generated'

export const apiCoreTypeToKind = numericCoreEngine

export function isSupportedCoreEditorKind(type: CoreResponse['type'] | undefined): boolean {
  return apiCoreTypeToKind(type) !== null
}

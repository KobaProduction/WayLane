import { $fetch } from '@/shared/api/http'
import { parseReplacement } from './blaze-archive-replacement'

export class ReplacementResponseUnknown extends Error {}
type Scope = { base: string; nodeUuid: string }
const operationPath = (base: string) => base + '/replacement'

export async function fetchReplacement({ base, nodeUuid }: Scope, signal: AbortSignal) {
  const response = await $fetch<unknown>(operationPath(base), { signal, retry: 0, timeout: 10000 })
  if (response === null) return null
  const operation = parseReplacement(response, nodeUuid)
  if (!operation) throw new ReplacementResponseUnknown('Unrecognized BlazeCore replacement receipt')
  return operation
}

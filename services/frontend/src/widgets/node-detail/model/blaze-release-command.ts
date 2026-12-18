import { $fetch } from '@/shared/api/http'
import { type ReleaseCommand } from './blaze-release-catalog'

export class BlazeReleaseReceiptUnknown extends Error {}

export async function queueBlazeRelease(base: string, command: ReleaseCommand): Promise<number> {
  const receipt = await $fetch<{ action: string; generation: number; status: string }>(base, {
    method: 'PUT', body: command, retry: 0, timeout: 10000,
  })
  if (receipt?.status !== 'pending' || receipt.action !== command.action || receipt.generation !== command.expected_generation + 1)
    throw new BlazeReleaseReceiptUnknown('BlazeCore release receipt did not match the confirmed operation')
  return receipt.generation
}

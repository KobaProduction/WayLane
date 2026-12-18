import { getModifySettingsUrl, type SettingsSchema } from '@/shared/api/generated'
import { $fetch } from '@/shared/api/http'

export type SettingsReceipt = { saved: SettingsSchema; refreshUnconfirmed: boolean }

export async function writeSettings(input: { data: SettingsSchema }): Promise<SettingsReceipt> {
  const response = await $fetch.raw<SettingsSchema>(getModifySettingsUrl(), {
    method: 'PUT',
    body: input.data,
    retry: 0,
  })
  if (!response._data) throw new Error('Empty settings receipt')
  return {
    saved: response._data,
    refreshUnconfirmed: response.headers.get('X-WayLane-Settings-Refresh') === 'unconfirmed',
  }
}

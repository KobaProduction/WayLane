import { useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { HWIDSettings } from '@/shared/api/generated'
import { defaultValues, hwidSettingsSchema, toDeviceLimit, type HwidSettingsFormInput } from './form'

function hwidFormValues(hwid?: HWIDSettings): HwidSettingsFormInput {
  if (!hwid) return defaultValues
  return {
    enabled: hwid.enabled ?? false,
    forced: hwid.forced ?? false,
    require_hwid_for_manual_sub: hwid.require_hwid_for_manual_sub ?? false,
    wireguard_device_limit: hwid.wireguard_device_limit ?? defaultValues.wireguard_device_limit,
    fallback_limit: toDeviceLimit(hwid.fallback_limit),
    min_limit: toDeviceLimit(hwid.min_limit),
    max_limit: toDeviceLimit(hwid.max_limit),
  }
}

export function useDeviceForm(settings?: { hwid: HWIDSettings }) {
  const hwid = settings?.hwid
  const values = useMemo(() => hwidFormValues(hwid), [hwid])
  return useForm<HwidSettingsFormInput>({ resolver: zodResolver(hwidSettingsSchema), values })
}

import { $fetch } from '@/shared/api/http'
import { editorSnapshot } from './access-draft'
import { toAccessFormValues } from './access-form-values'
import { subscriptionSchema } from './subscription-settings-schema'
import type { SubscriptionAccessSnapshot } from './subscription-access-contract'

export function downloadAccessBackup(snapshot: SubscriptionAccessSnapshot | undefined) {
  if (!snapshot) return
  const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'subscription-access.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function inspectAccessBackup(file: File, saved: SubscriptionAccessSnapshot | undefined) {
  const data: SubscriptionAccessSnapshot = JSON.parse(await file.text())
  if (!data.config.response_policy || !data.hwid || !saved) throw Error()
  const restored = editorSnapshot({ ...data, etag: saved.etag })
  const input = toAccessFormValues(restored.config)
  subscriptionSchema.parse(input)
  await $fetch('/api/subscription-access/preview', { method: 'POST', body: { draft: restored.config, hwid: restored.hwid, reason: 'allowed' } })
  return { input, restored }
}

export function accessBackupHwid({ hwid }: SubscriptionAccessSnapshot) {
  return { ...hwid, fallback_limit: hwid.fallback_limit ?? 0, min_limit: hwid.min_limit ?? 0, max_limit: hwid.max_limit ?? 0 }
}

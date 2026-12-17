import { useState } from 'react'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { useClipboard } from '@/shared/lib/use-clipboard'

export function useApiKeyCopyState(secret: string | null, t: TFunction) {
  const [copied, setCopied] = useState(false)
  const { copy } = useClipboard()
  const copyToClipboard = async () => {
    if (!secret) return
    if (await copy(secret)) {
      setCopied(true)
      toast.success(t('apiKeys.apiKeyCopySuccess'))
      setTimeout(() => setCopied(false), 2000)
    } else toast.error(t('copyFailed', { defaultValue: 'Failed to copy content' }))
  }
  return { copied, setCopied, copyToClipboard }
}

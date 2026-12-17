import { Check, Copy } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

interface ApiKeySecretRowProps {
  secret: string | null
  copied: boolean
  onCopy: () => void
  padded?: boolean
}

export function ApiKeySecretRow({ secret, copied, onCopy, padded }: ApiKeySecretRowProps) {
  const { t } = useTranslation()
  return (
    <div className={padded ? 'flex items-center gap-2 py-2' : 'flex items-center gap-2'}>
      <Input
        readOnly
        value={secret ?? ''}
        className="font-mono"
        onClick={(e) => (e.target as HTMLInputElement).select()}
      />
      <Button
        size="icon"
        variant="outline"
        onClick={onCopy}
        aria-label={t('apiKeys.apiKeyCopy')}
        title={t('apiKeys.apiKeyCopy')}
      >
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      </Button>
    </div>
  )
}

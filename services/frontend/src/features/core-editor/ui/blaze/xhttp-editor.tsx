import { useTranslation } from 'react-i18next'
import { Input } from '@/shared/ui/input'
import type { XhttpListener } from '../../model/blaze/runtime-snapshots'

export function XhttpFields({ item, path, onChange }: {
  item?: XhttpListener; path: string; onChange: (path: string) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  return <>
    <label className="block space-y-1 text-sm"><span>{tr('xhttpPath')}</span>
      <Input dir="ltr" value={path} maxLength={256} placeholder="/up" onChange={event => onChange(event.target.value)} />
    </label>
    <p className="text-xs text-muted-foreground">{tr(item ? 'xhttpEditInfo' : 'xhttpNewInfo')}</p>
    {item && <p className="text-xs text-muted-foreground">
      {tr(item.has_private_decryption ? 'xhttpPrivateDecryptionProtected' : 'xhttpNoPrivateDecryption')}
    </p>}
  </>
}

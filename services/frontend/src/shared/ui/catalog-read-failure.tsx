import { useTranslation } from 'react-i18next'
import { Button } from './button'

export function CatalogReadFailure({ retry, busy }: { retry: () => void; busy?: boolean }) {
  const { t } = useTranslation()
  return <div role="alert" className="space-y-2 rounded border p-4 text-sm">
    <p>{t('catalogFeedback.loadError')}</p>
    <Button size="sm" type="button" variant="outline" onClick={retry} disabled={busy}>{t('catalogFeedback.retry')}</Button>
  </div>
}

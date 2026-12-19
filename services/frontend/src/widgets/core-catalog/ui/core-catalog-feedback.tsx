import { useTranslation } from 'react-i18next'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'

type CatalogFeedbackProps = {
  status: 'loading' | 'error' | 'ready'; empty: boolean; filtered: boolean; refreshing: boolean
  retry: () => void; clear: () => void
}

export function CoreCatalogFeedback({ status, empty, filtered, refreshing, retry, clear }: CatalogFeedbackProps) {
  const { t } = useTranslation()
  if (status === 'error') return (
    <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <AlertDescription>{t('nodes.infrastructure.configurationLoadError')}</AlertDescription>
      <Button type="button" variant="outline" size="sm" onClick={retry} disabled={refreshing}>{t('nodes.infrastructure.refresh')}</Button>
    </Alert>
  )
  if (status !== 'ready' || !empty) return null
  return <Card role="status" className="px-4 py-6 text-center text-sm text-muted-foreground">
    {t(filtered ? 'nodes.infrastructure.configurationNoMatches' : 'nodes.infrastructure.configurationEmpty')}
    {filtered && <Button className="ms-2" size="sm" variant="ghost" onClick={clear}>{t('clear')}</Button>}
  </Card>
}

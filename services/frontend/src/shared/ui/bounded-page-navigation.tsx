import { useTranslation } from 'react-i18next'
import { Button } from './button'

type Props = { offset: number; limit: number; total: number; onOffset: (offset: number) => void; busy?: boolean }

export function BoundedPageNavigation({ offset, limit, total, onOffset, busy }: Props) {
  const { t } = useTranslation()
  if (!offset && total <= limit) return null
  const range = total > offset ? `${offset + 1}–${Math.min(total, offset + limit)}` : '0'
  return <nav className="flex items-center justify-between gap-2 text-sm" aria-label={t('previous') + ' / ' + t('next')}>
    <Button type="button" variant="outline" size="sm" disabled={!offset || busy}
      onClick={() => onOffset(Math.max(0, offset - limit))}>{t('previous')}</Button>
    <span aria-live="polite">{range} / {total}</span>
    <Button type="button" variant="outline" size="sm" disabled={offset + limit >= total || busy}
      onClick={() => onOffset(offset + limit)}>{t('next')}</Button>
  </nav>
}

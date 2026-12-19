import { Pagination, PaginationContent, PaginationItem, PaginationNext, PaginationPrevious } from '@/shared/ui/pagination'
import { useTranslation } from 'react-i18next'

export type CatalogPageNavigationProps = {
  canPrevious: boolean; canNext: boolean; loading: boolean
  previous: () => void; next: () => void
}

export function CatalogPageNavigation({ canPrevious, canNext, loading, previous, next }: CatalogPageNavigationProps) {
  const { t } = useTranslation()
  if (!canPrevious && !canNext) return null
  return <Pagination aria-label={t('previous') + ' / ' + t('next')}>
    <PaginationContent>
      <PaginationItem><PaginationPrevious type="button" aria-label={t('previous')} disabled={!canPrevious || loading} onClick={previous} /></PaginationItem>
      <PaginationItem><PaginationNext type="button" aria-label={t('next')} disabled={!canNext || loading} onClick={next} /></PaginationItem>
    </PaginationContent>
  </Pagination>
}

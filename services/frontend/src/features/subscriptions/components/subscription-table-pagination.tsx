import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useTranslation } from 'react-i18next'

type SubscriptionTablePaginationProps = {
  pageIndex: number
  pageSize: number
  total: number
  onPageChange: (pageIndex: number) => void
  onPageSizeChange: (pageSize: number) => void
}

export function SubscriptionTablePagination({
  pageIndex,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}: SubscriptionTablePaginationProps) {
  const { t } = useTranslation()
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const start = total === 0 ? 0 : currentPage * pageSize + 1
  const end = Math.min(total, (currentPage + 1) * pageSize)

  return (
    <div className="flex flex-col gap-3 border-t px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
        <span className="tabular-nums">{start}–{end} / {total}</span>
        <label className="flex items-center gap-2">
          <span>{t('itemsPerPage', { defaultValue: 'Items per page' })}</span>
          <Select
            value={String(pageSize)}
            onValueChange={value => onPageSizeChange(Number(value))}
          >
            <SelectTrigger className="h-8 w-[76px]" aria-label={t('itemsPerPage', { defaultValue: 'Items per page' })}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[10, 20, 50].map(size => (
                <SelectItem key={size} value={String(size)}>{size}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      </div>
      <Pagination className="mx-0 w-auto justify-end">
        <PaginationContent>
          <PaginationItem>
            <PaginationPrevious
              aria-label={t('previous')}
              disabled={currentPage === 0}
              onClick={() => onPageChange(currentPage - 1)}
            />
          </PaginationItem>
          <PaginationItem>
            <span className="px-2 text-xs tabular-nums text-muted-foreground">
              {currentPage + 1} / {pageCount}
            </span>
          </PaginationItem>
          <PaginationItem>
            <PaginationNext
              aria-label={t('next')}
              disabled={currentPage >= pageCount - 1}
              onClick={() => onPageChange(currentPage + 1)}
            />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  )
}

import { useState } from 'react'

export function useNotificationPagination<T>(rows: readonly T[]) {
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(10)
  const currentPage = Math.min(pageIndex, Math.max(1, Math.ceil(rows.length / pageSize)) - 1)
  return {
    currentPage, pageSize, total: rows.length, visibleRows: rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize),
    setPageIndex, changePageSize: (size: number) => { setPageSize(size); setPageIndex(0) },
  }
}

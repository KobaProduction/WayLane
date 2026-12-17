type SearchFields<Row> = (row: Row) => readonly (string | null | undefined)[]

export function filterCatalogRows<Row>(rows: Row[], search: string, fields: SearchFields<Row>): Row[]
export function filterCatalogRows<Row>(rows: Row[] | undefined, search: string, fields: SearchFields<Row>): Row[] | undefined
export function filterCatalogRows<Row>(rows: Row[] | undefined, search: string, fields: SearchFields<Row>) {
  const query = search.trim().toLowerCase()
  if (!query || !rows) return rows
  return rows.filter(row => fields(row).some(value => value?.toLowerCase().includes(query)))
}

export function catalogEmptyState(rows: unknown[] | undefined, search: string, loading: boolean) {
  const empty = !loading && !rows?.length
  const searching = !!search.trim()
  return { isEmpty: empty && !searching, isSearchEmpty: empty && searching }
}

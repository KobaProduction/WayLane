/** Saved document navigation keeps the chosen engine and unrelated search params. */
export function selectSavedDocument(current: URLSearchParams, id: string | null): URLSearchParams {
  const next = new URLSearchParams(current)
  if (id) next.set('config', id)
  else next.delete('config')
  return next
}

/** Search document name and safe listener labels, without inspecting encrypted payloads. */
export function filterSavedDocuments<T extends { name: string; native_summary?: { names?: string[] } }>(items: T[], term: string): T[] {
  const needle = term.trim().toLocaleLowerCase()
  if (!needle) return items
  return items.filter(item => `${item.name} ${item.native_summary?.names?.join(' ') ?? ''}`.toLocaleLowerCase().includes(needle))
}

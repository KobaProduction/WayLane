export function presetResourceState(query: { isError: boolean; isPending: boolean }) {
  if (query.isError) return 'unavailable'
  return query.isPending ? 'loading' : 'ready'
}

export function consumeGroupCreateIntent(query: URLSearchParams, allowed: boolean) {
  const values = query.getAll('create')
  if (!allowed || values.length !== 1 || values[0] !== '1') return null
  const rest = new URLSearchParams(query)
  rest.delete('create')
  return rest
}

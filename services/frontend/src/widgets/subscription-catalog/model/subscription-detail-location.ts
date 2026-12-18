const detailParameter = 'subscription'
const subscriptionId = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

export function readDetailUuid(search: string) {
  const value = new URLSearchParams(search).get(detailParameter)
  return value && subscriptionId.test(value) ? value : null
}

export function subscriptionDetailSearch(search: string, uuid: string | null) {
  const next = new URLSearchParams(search)
  if (uuid === null) next.delete(detailParameter)
  else next.set(detailParameter, uuid)
  return next.size ? '?' + next.toString() : ''
}

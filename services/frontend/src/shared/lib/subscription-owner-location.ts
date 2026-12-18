const maxOwnerId = 2_147_483_647

export function readSubscriptionOwnerId(value: string | null) {
  if (!value || !/^[1-9]\d{0,9}$/.test(value)) return null
  const ownerId = Number(value)
  return ownerId <= maxOwnerId ? ownerId : null
}

export function subscriptionOwnerPreviewHref(ownerId: number) {
  return '/subscriptions?' + new URLSearchParams({ owner: String(ownerId) })
}

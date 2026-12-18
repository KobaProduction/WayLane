import { expect, test } from 'bun:test'
import { readSubscriptionOwnerId, subscriptionOwnerPreviewHref } from './subscription-owner-location'

test('administrator preview links are exact and invalid IDs cannot broaden the preview', () => {
  expect(subscriptionOwnerPreviewHref(8)).toBe('/subscriptions?owner=8')
  expect(readSubscriptionOwnerId('8')).toBe(8)
  expect(readSubscriptionOwnerId('2147483647')).toBe(2_147_483_647)
  for (const invalid of ['', '0', '-8', '08', '8.0', '8tail', '2147483648', null]) {
    expect(readSubscriptionOwnerId(invalid)).toBeNull()
  }
})

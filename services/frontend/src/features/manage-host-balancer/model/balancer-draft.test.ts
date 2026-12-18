import { expect, test } from 'bun:test'
import { balancerDraft, balancerPayload, probesHosts, selectMember } from './balancer-draft'

test('balancing is a named group of 2–32 unique existing hosts, not individual host settings', () => {
  const draft = { ...balancerDraft(), name: '  Test  ', host_ids: [1] }
  expect(balancerPayload(draft)).toBeNull()
  expect(balancerPayload({ ...draft, host_ids: [1, 1] })).toBeNull()
  expect(balancerPayload({ ...draft, host_ids: [1, 2] })).toMatchObject({ name: 'Test', host_ids: [1, 2] })
  const full = Array.from({ length: 32 }, (_, i) => i + 1)
  expect(selectMember(full, 45, true)).toEqual(full)
  expect(selectMember(full, 1, false)).toEqual(full.slice(1))
})

test('Xray probing depends on strategy and respects the API interval limits', () => {
  expect(probesHosts('random')).toBe(false)
  expect(probesHosts('leastPing')).toBe(true)
  expect(probesHosts('leastLoad')).toBe(true)
  expect(balancerPayload({ ...balancerDraft(), name: 'Test', host_ids: [1, 2], strategy: 'leastPing', probe_interval: 29 })).toBeNull()
})
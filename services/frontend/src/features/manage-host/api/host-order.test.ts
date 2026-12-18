import { expect, test } from 'bun:test'
import type { BaseHost } from '@/shared/api/generated'
import { hostOrderRequest } from './host-order'

test('host order never sends addresses, settings or updates to an unknown draft', () => {
  const initial = [{ id: 2, priority: 10, remark: 'previous description' }, { id: 5, priority: 23, port: 443 }] as BaseHost[]
  expect(hostOrderRequest(initial, [...initial].reverse())).toEqual({
    expected: [{ id: 2, priority: 10 }, { id: 5, priority: 23 }],
    ordered: [5, 2],
  })
  expect(hostOrderRequest(initial, [{ ...initial[0], id: null }])).toBeUndefined()
})

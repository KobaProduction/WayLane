import { expect, test } from 'bun:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { catalogTrafficRefresh } from './catalog-traffic'

test('live refresh coalesces overlapping commits without losing the last one or reloading links', async () => {
  const client = new QueryClient()
  const key = ['subscriptions', 'catalog']
  const updates = catalogTrafficRefresh(client, key)
  let reads = 0
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  const page = new QueryObserver(client, {
    queryKey: [...key, 'page'], initialData: 0, staleTime: Infinity,
    queryFn: async () => { const count = ++reads; await blocked; return count },
  })
  const links = new QueryObserver(client, {
    queryKey: ['subscriptions', 'links'], initialData: 'original', staleTime: Infinity, queryFn: () => 'reloaded',
  })
  const stopPage = page.subscribe(() => {})
  const stopLinks = links.subscribe(() => {})
  const first = updates.refresh()
  await updates.refresh()
  await updates.refresh()
  expect(reads).toBe(1)
  release()
  await first
  expect(page.getCurrentResult().data).toBe(2)
  expect(links.getCurrentResult().data).toBe('original')
  updates.close()
  await updates.refresh()
  expect(reads).toBe(2)
  stopPage()
  stopLinks()
  client.clear()
})

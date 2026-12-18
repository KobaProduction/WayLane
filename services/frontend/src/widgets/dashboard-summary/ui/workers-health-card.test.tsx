import { expect, test } from 'bun:test'
import { createInstance } from 'i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { getGetWorkersHealthQueryKey, type WorkersHealth } from '@/shared/api/generated'
import WorkersHealthCard from './workers-health-card'

const i18n = createInstance()
await i18n.init({ lng: 'en', resources: { en: { translation: {} } }, react: { useSuspense: false } })

const workerKey = getGetWorkersHealthQueryKey()
const render = (client: QueryClient) => renderToStaticMarkup(
  <QueryClientProvider client={client}><I18nextProvider i18n={i18n}><WorkersHealthCard /></I18nextProvider></QueryClientProvider>,
)

test('both disabled are visible, and one missing observation is not healthy', () => {
  const client = new QueryClient()
  client.setQueryData(workerKey, { scheduler: { status: 'disabled' }, node: { status: 'disabled' } })
  expect(render(client)).toContain('>Disabled<')
  client.setQueryData(workerKey, { scheduler: { status: 'ok' } })
  expect(render(client)).toContain('>Unknown<')
})

test('refetch failure shows a retry but does not show cached healthy state or response times', async () => {
  const client = new QueryClient()
  const healthy: WorkersHealth = {
    scheduler: { status: 'ok', response_time_ms: 21 },
    node: { status: 'ok' },
  }
  client.setQueryData(workerKey, healthy)
  expect(render(client)).toContain('>Healthy<')
  await expect(client.fetchQuery({
    queryKey: workerKey,
    queryFn: async () => { throw new Error('synthetic unavailable result') },
    retry: false,
  })).rejects.toThrow('synthetic unavailable')
  expect(client.getQueryData<WorkersHealth>(workerKey)).toEqual(healthy)
  const failed = render(client)
  expect(failed).toContain('>Unavailable<')
  expect(failed).toContain('>Retry<')
  expect(failed).not.toContain('>Healthy<')
  expect(failed).not.toContain('21 ms')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createInstance } from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { MemoryRouter } from 'react-router'
import { getGetCurrentAdminQueryKey, type AdminDetails } from '@/shared/api/generated'
import Dashboard from './dashboard-page'

const i18n = createInstance()
await i18n.init({ lng: 'en', resources: { en: { translation: {} } }, react: { useSuspense: false } })

type Permissions = NonNullable<AdminDetails['role']>['permissions']

function dashboardMarkup(permissions: Permissions) {
  const client = new QueryClient()
  client.setQueryData(getGetCurrentAdminQueryKey(), {
    id: 1, username: 'operator', status: 'active', role: { permissions, is_owner: false },
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter><Dashboard /></MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  )
}

test('system reader can see worker health without permission to see subscription statistics', () => {
  const markup = dashboardMarkup({ system: { read: true } })
  assert.match(markup, /Workers Health/)
  assert.doesNotMatch(markup, /dashboardOverview\.totalSubscriptions/)
})

test('node statistics or subscription reads cannot expose worker health', () => {
  const markup = dashboardMarkup({ nodes: { stats: true }, subscriptions: { read: true } })
  assert.doesNotMatch(markup, /Workers Health/)
  assert.match(markup, /dashboardOverview\.totalSubscriptions/)
})

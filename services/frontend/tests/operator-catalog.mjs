// Run using an actual production build: WAYLANE_VISUAL_BUILD=build node tests/operator-catalog.mjs
// All HTTP and websocket traffic is intercepted outside the isolated SPA origin.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

process.env.VITE_BASE_API = '/'
process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.BASE_URL = '/'
const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
const uuid = 'a1100000-0000-4000-8000-000000000001'
const record = {
  uuid, managed: false, entitlement: 'payment_required', entitlement_revision: 0, technical_status: 'disabled',
  group_ids: [4, 6], expire_at: null, traffic_limit: 2147483648, used_traffic: 1073741824,
  device_tracking: false, device_limit: null, effective_device_limit: 0,
}
const actor = { id: 21, username: 'operator-test', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
const groups = [{ id: 4, name: 'Fixture Alpha' }, { id: 6, name: 'Fixture Beta' }]
const urlFor = (origin, path) => origin + '/#' + path

try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch().catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(12000)
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'en'))
  await page.routeWebSocket('**/*', socket => socket.close())
  const writes = []
  const fatal = []
  page.on('pageerror', error => fatal.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (!['GET', 'HEAD'].includes(request.method())) {
      writes.push(url.pathname)
      return route.abort()
    }
    const responses = {
      '/api/admin': actor,
      '/api/subscriptions': { total: 1, limit: 30, offset: 0, items: [record] },
      '/api/subscriptions/group-options': { groups, total: groups.length },
      ['/api/subscriptions/' + uuid]: record,
    }
    return route.fulfill({ json: responses[url.pathname] ?? {} })
  })
  const waitForCatalog = (key, value) => page.waitForRequest(request => {
    const url = new URL(request.url())
    return url.pathname === '/api/subscriptions' && url.searchParams.getAll(key).includes(value)
  })
  await page.goto(urlFor(origin, '/subscriptions'))
  const table = page.getByRole('table', { name: 'Subscriptions', exact: true })
  await table.getByRole('row').nth(1).waitFor()
  await table.getByText('1 GiB / 2 GiB', { exact: true }).waitFor()
  assert.equal(await table.evaluate(element => element.scrollWidth <= 390), true, 'compact mobile table fits the viewport')
  await page.getByRole('searchbox', { name: 'Subscription ID' }).fill('A110')
  const search = waitForCatalog('uuid_search', 'a110')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await search
  const byStatus = waitForCatalog('technical_status', 'disabled')
  await page.getByLabel('Technical status', { exact: true }).selectOption('disabled')
  await byStatus
  const sorted = waitForCatalog('sort', '-used_traffic')
  await page.getByLabel('Sort by', { exact: true }).selectOption('-used_traffic')
  await sorted
  await page.getByText('Groups selected: 0', { exact: true }).click()
  const byAlpha = waitForCatalog('group_ids', '4')
  await page.getByRole('checkbox', { name: 'Fixture Alpha' }).click()
  await byAlpha
  await page.getByRole('checkbox', { name: 'Fixture Alpha', checked: true }).waitFor()
  const byGroup = waitForCatalog('group_ids', '6')
  await page.getByRole('checkbox', { name: 'Fixture Beta' }).click()
  const groupedRequest = new URL((await byGroup).url())
  assert.deepEqual(groupedRequest.searchParams.getAll('group_ids'), ['4', '6'])
  const identity = table.getByRole('link', { name: new RegExp(uuid) })
  await identity.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('dialog').getByText(uuid, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await table.waitFor()
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-subscription-link'))
  const restored = new URLSearchParams(new URL(page.url()).hash.split('?')[1])
  assert.equal(restored.get('uuid'), 'a110')
  assert.equal(restored.get('status'), 'disabled')
  assert.deepEqual(restored.getAll('group'), ['4', '6'])
  assert.deepEqual(writes, [])
  assert.deepEqual(fatal, [])
  console.log('Operator catalog: compact mobile table, actual used/quota, UUID/status/order/two-group wire filters, keyboard detail and focus restoration passed.')
} finally {
  await browser?.close()
  await server.close()
}

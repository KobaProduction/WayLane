// Run using an actual production build: WAYLANE_VISUAL_BUILD=build node tests/operator-catalog.mjs
// All HTTP and websocket traffic is intercepted outside the isolated SPA origin.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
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
  uuid, last_traffic_at: '2026-12-10T10:00:00Z', last_refresh_at: '2026-12-11T12:00:00Z', note: 'Home router', managed: false, entitlement: 'payment_required', entitlement_revision: 0, technical_status: 'disabled',
  group_ids: [4, 6], expire_at: null, traffic_limit: 2147483648, used_traffic: 1073741824,
  device_tracking: false, device_limit: null, effective_device_limit: 0,
}
const actor = { id: 21, username: 'operator-test', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
const groups = [{ id: 4, name: 'Fixture Alpha' }, { id: 6, name: 'Fixture Beta' }]
const english = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const title = key => english[key] ?? key.split('.').reduce((value, part) => value?.[part], english)
const alternate = 'a1100000-0000-4000-8000-000000000002'

const urlFor = (origin, path) => origin + '/#' + path

try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined }).catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(12000)
  await page.addInitScript(() => {
    localStorage.setItem('i18nextLng', 'en')
    localStorage.setItem('token', 'fixture')
  })
  await page.routeWebSocket('**/*', socket => socket.close())
  let session = actor
  let wrongDetail = false
  let failRefresh = false
  let signalTraffic
  const traffic = new Promise(resolve => { signalTraffic = resolve })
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
    if (url.pathname === '/api/subscriptions/traffic/events') {
      return traffic.then(() => route.fulfill({ contentType: 'text/event-stream', body: 'event: subscriptions.traffic\ndata: {}\n\n' }))
    }
    if (failRefresh && url.pathname === '/api/subscriptions/' + uuid)
      return route.fulfill({ status: 503, json: {} })
    const responses = {
      '/api/admin': session,
      '/api/subscriptions': { total: 1, limit: 30, offset: 0, items: [record] },
      '/api/subscriptions/group-options': { groups, total: groups.length },
      ['/api/subscriptions/' + uuid]: wrongDetail ? { ...record, uuid: alternate } : { ...record, edit_version: session === actor ? 'v1' : null },
    }
    return route.fulfill({ json: responses[url.pathname] ?? {} })
  })
  const waitForCatalog = (key, value) => page.waitForRequest(request => {
    const url = new URL(request.url())
    return url.pathname === '/api/subscriptions' && url.searchParams.getAll(key).includes(value)
  })
  await page.goto(urlFor(origin, '/subscriptions'), { timeout: 90000, waitUntil: 'domcontentloaded' })
  const table = page.getByRole('table', { name: 'Subscriptions', exact: true })
  await table.getByRole('row').nth(1).waitFor()
  await table.getByText('1 GiB / 2 GiB', { exact: true }).waitFor()
  const headers = await table.getByRole('columnheader').allTextContents()
  const uuidIndex = headers.indexOf(title('subscriptionOperator.uuidColumn'))
  assert.ok(uuidIndex >= 0)
  assert.equal(headers[uuidIndex + 1], title('subscriptionOperator.noteColumn'))
  const cells = table.getByRole('row').nth(1).getByRole('cell')
  assert.equal(await cells.nth(uuidIndex).getByRole('link', { name: new RegExp(uuid) }).textContent(), 'a110…0001')
  assert.equal(await cells.nth(uuidIndex + 1).textContent(), record.note)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 390), true, 'table scroll stays within the mobile viewport')
  await page.getByRole('searchbox', { name: 'Subscription ID' }).fill('A110')
  const search = waitForCatalog('uuid_search', 'a110')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await search
  const byStatus = waitForCatalog('technical_status', 'disabled')
  await page.getByRole('combobox', { name: title('status'), exact: true }).selectOption('disabled')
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
  const trafficLink = page.getByRole('dialog').getByRole('link', { name: title('subscriptionOperator.serverTraffic') })
  assert.equal(new URL(await trafficLink.evaluate(link => link.href)).hash, '#/statistics/subscription-traffic?subscription_uuid=' + uuid)
  const note = page.getByRole('dialog').getByRole('textbox', { name: title('subscriptionOperator.note') })
  await note.fill('Unsaved note')
  failRefresh = true
  signalTraffic()
  const retry = page.getByRole('dialog').getByRole('button', { name: title('retry') })
  await retry.waitFor()
  assert.equal(await note.isVisible(), false)
  failRefresh = false
  await retry.click()
  await note.waitFor()
  assert.equal(await note.inputValue(), 'Unsaved note')
  await page.keyboard.press('Escape')
  await table.waitFor()
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-subscription-link'))
  const restored = new URLSearchParams(new URL(page.url()).hash.split('?')[1])
  assert.equal(restored.get('uuid'), 'a110')
  assert.equal(restored.get('status'), 'disabled')
  assert.deepEqual(restored.getAll('group'), ['4', '6'])
  await page.getByLabel(title('gridView'), { exact: true }).click()
  const card = page.getByRole('article').filter({ has: page.getByRole('link', { name: new RegExp(uuid) }) })
  await card.getByText('1 GiB / 2 GiB', { exact: true }).waitFor()
  await card.getByText(record.note, { exact: true }).waitFor()
  assert.deepEqual(await card.locator('time').evaluateAll(times => times.map(time => time.dateTime)), [record.last_traffic_at, record.last_refresh_at])
  const gridIdentity = card.getByRole('link', { name: new RegExp(uuid) })
  await gridIdentity.focus()
  await page.keyboard.press('Enter')
  const detail = page.getByRole('dialog')
  const technical = detail.getByRole('heading').getByText(title('subscriptionOperator.technicalStates.disabled'), { exact: true })
  await technical.waitFor()
  await page.keyboard.press('Escape')
  await gridIdentity.waitFor()
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-subscription-link'))

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByLabel(title('listView'), { exact: true }).click()
  const row = table.getByRole('row').nth(1)
  await row.getByText('1 GiB / 2 GiB', { exact: true }).waitFor()
  await table.getByRole('columnheader', { name: title('subscriptionOperator.activity') }).waitFor()
  assert.deepEqual(await row.locator('time').evaluateAll(times => times.map(time => time.dateTime)), [record.last_traffic_at, record.last_refresh_at])
  await row.getByText('1 GiB / 2 GiB', { exact: true }).click()
  await detail.getByText(uuid, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await row.waitFor()

  session = { ...actor, id: 22, username: 'read-only fixture', role: { id: 2, is_owner: false, permissions: { subscriptions: { read: true } } } }
  await page.reload()
  const visibleRecord = table.getByRole('link', { name: new RegExp(uuid) })
  await visibleRecord.click()
  await technical.waitFor()
  assert.equal(await detail.getByRole('button', { name: title('subscriptionOperator.actions.reissue'), exact: true }).count(), 0)
  assert.equal(await detail.getByRole('button', { name: title('subscriptionOperator.actions.enable'), exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await visibleRecord.waitFor()
  wrongDetail = true
  await visibleRecord.click()
  const readFailure = detail.getByText(title('subscriptionOperator.readFailed'), { exact: true })
  await readFailure.waitFor()
  assert.equal(await readFailure.getAttribute('role'), 'alert')
  assert.equal(await detail.getByText(alternate, { exact: true }).count(), 0)
  assert.equal(await detail.getByRole('button', { name: title('subscriptionCopyLink'), exact: true }).count(), 0)

  assert.deepEqual(writes, [])
  assert.deepEqual(fatal, [])
  console.log('Operator catalog: compact mobile table, actual used/quota, UUID/status/order/two-group wire filters, mobile grid and desktop list, restored keyboard focus, read-only ACL, detail ID fence passed.')
} finally {
  await browser?.close()
  await server.close()
}

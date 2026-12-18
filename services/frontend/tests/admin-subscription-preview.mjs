// Run on a production build: WAYLANE_VISUAL_BUILD=build node tests/admin-subscription-preview.mjs
// Origin-local synthetic API only; no real records, roles, network writes or subscription actions.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const i18n = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const labels = i18n.adminSubscriptionPreview
const target = { id: 8, username: 'preview-target', status: 'active', total_users: 500, role: { id: 2, is_owner: false } }
const own = { id: 9, username: 'preview-delegate', status: 'active', total_users: 700,
  role: { id: 3, is_owner: false, permissions: { admins: { read: true, update: true }, subscriptions: { read: { scope: 1 } } } } }
const owner = { id: 1, username: 'preview-owner', status: 'active', role: { id: 1, is_owner: true, permissions: {} } }
const item = { uuid: 'bca20000-0000-4000-8000-000000000001', technical_status: 'active', entitlement: 'active',
  managed: true, group_ids: [], effective_device_limit: null, device_tracking: false }
const normal = { ...item, uuid: 'bca20000-0000-4000-8000-000000000002', managed: false }

async function fixture(browser, origin, admin, mobile = false, catalog = 'current') {
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block',
    viewport: mobile ? { width: 390, height: 844 } : { width: 1400, height: 900 } })
  page.setDefaultTimeout(20000)
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'en'))
  await page.routeWebSocket('**/*', socket => socket.close())
  const reads = []
  const writes = []
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (!['GET', 'HEAD'].includes(req.method())) { writes.push(url.pathname); return route.abort() }
    reads.push(url)
    if (url.pathname === '/api/admin') return route.fulfill({ json: admin })
    if (url.pathname === '/api/admins') return route.fulfill({ json: { admins: [target, own], total: 2, active: 2 } })
    if (url.pathname === '/api/subscriptions') {
      const ownerId = url.searchParams.get('owner_id')
      const base = { items: [normal], total: 1, limit: 30, offset: 0 }
      if (!ownerId || catalog === 'legacy') return route.fulfill({ json: base })
      const owner_scope_id = Number(ownerId) + (catalog === 'mismatched' ? 100 : 0)
      return route.fulfill({ json: { ...base, items: [catalog === 'mismatched' ? normal : item], owner_scope_id } })
    }
    return route.fulfill({ json: {} })
  })
  return { page, reads, writes, errors, url: path => origin + '/#' + path }
}

async function openActions(f, record, mobile) {
  const { page } = f
  if (mobile) {
    await page.getByRole('row').filter({ hasText: record.username })
      .getByRole('button', { name: i18n.admins.expandDetails, exact: true }).click()
  }
  const action = page.getByRole('button', { name: labels.actions.replace('{{name}}', record.username), exact: true })
  await action.focus()
  await action.press('Enter')
}

async function allowedPreview(f, mobile = false) {
  const { page, reads } = f
  await page.goto(f.url('/admins'))
  await openActions(f, target, mobile)
  await page.getByRole('menuitem', { name: labels.accountsDisable, exact: true }).waitFor()
  await page.getByRole('menuitem', { name: labels.view, exact: true }).click()
  await page.waitForURL(f.url('/subscriptions?owner=8'))
  await page.getByRole('heading', { name: labels.title, exact: true }).waitFor()
  const table = page.getByRole('table', { name: labels.title, exact: true })
  await table.getByText(item.uuid, { exact: true }).waitFor()
  assert.equal(await table.getByText(normal.uuid, { exact: true }).count(), 0)
  assert.equal(await table.getByRole('link').count(), 0, 'preview rows cannot open a mutation path')
  assert.equal(await table.getByRole('checkbox').count(), 0)
  assert.equal(await page.getByRole('button', { name: i18n.createSubscription, exact: true }).count(), 0)
  const listRead = reads.filter(url => url.pathname === '/api/subscriptions')
  assert.equal(listRead.length, 1)
  assert.equal(listRead[0].searchParams.get('owner_id'), '8')
  assert.equal(await page.getByText('500', { exact: true }).count(), 0, 'do not reuse admin total as an owner-preview count')
}

async function ownScopeAndTamperedUrl(f) {
  const { page, reads } = f
  await page.goto(f.url('/admins'))
  await openActions(f, target, false)
  assert.equal(await page.getByRole('menuitem', { name: labels.view, exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  // An own-scope direct preview requests only the authenticated account.
  await page.goto(f.url('/subscriptions?owner=9'))
  await page.getByRole('table', { name: labels.title, exact: true }).getByText(item.uuid, { exact: true }).waitFor()
  const queriesBefore = reads.filter(url => url.pathname === '/api/subscriptions').length
  await page.goto(f.url('/subscriptions?owner=8'))
  await page.getByText(labels.unavailable, { exact: true }).waitFor()
  assert.equal(reads.filter(url => url.pathname === '/api/subscriptions').length, queriesBefore)
  await page.goto(f.url('/subscriptions?owner=9&owner=8'))
  await page.getByText(labels.unavailable, { exact: true }).waitFor()
  assert.equal(reads.filter(url => url.pathname === '/api/subscriptions').length, queriesBefore)
}

async function unverifiedBackendIsUnavailable(f) {
  const { page, reads } = f
  await page.goto(f.url('/subscriptions?owner=8'))
  await page.getByText(labels.unavailable, { exact: true }).waitFor()
  assert.equal(reads.filter(url => url.pathname === '/api/subscriptions' && url.searchParams.get('owner_id') === '8').length, 1)
  assert.equal(await page.getByRole('table', { name: labels.title, exact: true }).count(), 0)
  assert.equal(await page.getByText(normal.uuid, { exact: true }).count(), 0)
  assert.equal(await page.getByText(item.uuid, { exact: true }).count(), 0)
  assert.equal(await page.getByText(labels.empty, { exact: true }).count(), 0)
}

const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch().catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  const run = async (label, check, admin, mobile, catalog) => {
    const f = await fixture(browser, origin, admin, mobile, catalog)
    await check(f, mobile)
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.errors, [])
    await f.page.close()
    console.log('PASS ' + label)
  }
  await run('desktop administrator actions separate from exact read-only subscription preview', allowedPreview, owner)
  await run('mobile expanded administrator row has the same scoped preview', allowedPreview, owner, true)
  await run('own-scope preview does not fetch unauthorized or ambiguous owner URLs', ownScopeAndTamperedUrl, own)
  await run('legacy backend cannot render its unfiltered results in an owner preview', unverifiedBackendIsUnavailable, owner, false, 'legacy')
  await run('mismatched scope never renders rows or the confirmed empty state', unverifiedBackendIsUnavailable, owner, false, 'mismatched')
} finally {
  await browser?.close()
  await server.close()
}

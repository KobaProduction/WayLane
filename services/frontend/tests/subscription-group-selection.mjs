// Run against the shared production build: WAYLANE_VISUAL_BUILD=build node tests/subscription-group-selection.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const groups = [{ id: 4, name: 'Fixture Alpha', is_disabled: false, inbound_tags: ['red', 'retained'] }, { id: 6, name: 'Fixture Beta', is_disabled: false }]
const uuid = 'a1100000-0000-4000-8000-000000000001'
const assigned = { uuid, managed: false, entitlement: 'active', entitlement_revision: 1, edit_version: 'fixture-1',
  technical_status: 'active', group_ids: [6], expire_at: null, traffic_limit: null, used_traffic: 0,
  device_tracking: false, device_limit: null, effective_device_limit: null }
const owner = { id: 1, username: 'operator-test', status: 'active', is_owner: true, role: { id: 1, is_owner: true, permissions: {} } }
const locale = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const requests = []
const writes = []

function response(url) {
  if (url.pathname === '/api/admin') return owner
  if (url.pathname === '/api/subscriptions') return { items: [assigned], limit: 30, offset: 0, total: 1 }
  if (url.pathname === '/api/subscriptions/' + uuid) return assigned
  if (url.pathname === '/api/subscriptions/group-options') {
    const search = url.searchParams.get('search')?.toLowerCase() ?? ''
    const matches = groups.filter(group => group.name.toLowerCase().includes(search))
    return { groups: matches, total: matches.length }
  }
  if (url.pathname === '/api/groups/inbound-options') return ['red', 'blue', 'green']
  if (url.pathname === '/api/group/4') return groups[0]
  if (url.pathname === '/api/group/4/subscriptions') {
    const members = url.searchParams.get('assigned') === 'false' ? [uuid] : []
    return { uuids: members, total: members.length }
  }
  return {}
}

async function selection(page, origin) {
  await page.goto(origin + '/#/subscriptions')
  const table = page.getByRole('table', { name: locale.subscriptions, exact: true })
  const header = table.getByRole('checkbox', { name: locale.subscriptionOperator.selectPage, exact: true })
  await header.click()
  await table.getByRole('checkbox', { name: locale.subscriptions + ' ' + uuid, checked: true }).waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  await header.click()
  await table.getByRole('checkbox', { name: locale.subscriptions + ' ' + uuid, checked: false }).waitFor()

  await page.getByRole('button', { name: locale.createSubscription, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: locale.createSubscription })
  await dialog.getByRole('checkbox', { name: groups[1].name, exact: true }).click()
  await dialog.getByRole('searchbox', { name: locale.subscriptionOperator.groupSearch }).fill('Alpha')
  await dialog.getByRole('checkbox', { name: groups[1].name, exact: true }).waitFor({ state: 'hidden' })
  const select = dialog.getByRole('checkbox', { name: locale.subscriptionOperator.selectPage, exact: true })
  await select.click()
  await dialog.getByRole('checkbox', { name: groups[0].name, exact: true, checked: true }).waitFor()
  const retained = dialog.getByRole('button', { name: locale.remove + ': ' + groups[1].name, exact: true })
  await retained.waitFor()
  await select.click()
  await dialog.getByRole('checkbox', { name: groups[0].name, exact: true, checked: false }).waitFor()
  await retained.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
}

async function inboundPicker(page) {
  await page.getByText('red', { exact: true }).waitFor()
  await page.getByRole('button', { name: locale.editGroup, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: locale.editGroup, exact: true })
  const inbound = name => dialog.getByRole('checkbox', { name, exact: true })
  await inbound('red').waitFor()
  assert.ok(await inbound('red').isChecked())
  const search = dialog.getByRole('searchbox', { name: locale.searchInbounds, exact: true })
  await search.fill('blue')
  await dialog.getByRole('button', { name: locale.groupInbounds.selectVisible, exact: true }).click()
  assert.ok(await inbound('blue').isChecked())
  await dialog.getByRole('button', { name: locale.groupInbounds.clearVisible, exact: true }).click()
  await search.fill('')
  assert.ok(await inbound('red').isChecked())
  assert.ok(!await inbound('blue').isChecked())
  await dialog.getByRole('button', { name: locale.remove + ' retained', exact: true }).waitFor()
  await dialog.getByRole('button', { name: locale.cancel, exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function membership(page, origin) {
  const first = requests.length
  await page.goto(origin + '/#/subscriptions/groups?group=4')
  await inboundPicker(page)
  const before = page.getByRole('tab', { name: locale.groupCatalog.members, exact: true })
  const after = page.getByRole('tab', { name: locale.groupCatalog.available, exact: true })
  await before.focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await after.evaluate(element => element === document.activeElement), true)
  assert.equal(await before.getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Enter')
  const panel = page.getByRole('tabpanel', { name: locale.groupCatalog.available, exact: true })
  await panel.getByRole('link', { name: uuid, exact: true }).waitFor()
  const choose = panel.getByRole('button', { name: locale.groupCatalog.assign, exact: true })
  await choose.click()
  const review = page.getByRole('dialog', { name: locale.groupCatalog.reviewMembership })
  await review.getByRole('button', { name: locale.groupCatalog.assign, exact: true }).waitFor()
  await review.getByRole('button', { name: locale.cancel, exact: true }).click()
  await review.waitFor({ state: 'hidden' })
  await page.waitForFunction(label => document.activeElement?.textContent?.trim() === label, locale.groupCatalog.assign)
  const reads = requests.slice(first)
  assert(!reads.some(url => url.pathname === '/api/groups'), 'direct group detail must only read its group, not the catalog')
  assert(reads.some(url => url.pathname.endsWith('/4/subscriptions') && url.searchParams.get('assigned') === 'false'))
}

process.env.VITE_BASE_API = '/'
process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.BASE_URL = '/'
const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null }, logLevel: 'error',
})
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined }).catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  page.setDefaultTimeout(12000)
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'en'))
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (!['GET', 'HEAD'].includes(request.method())) { writes.push(url.pathname); return route.abort() }
    requests.push(url)
    return route.fulfill({ json: response(url) })
  })
  await selection(page, origin)
  await membership(page, origin)
  assert.deepEqual(writes, [])
  console.log('Subscription page selection, filtered group preservation, keyboard member tabs, scoped detail and cancelled membership review passed.')
} finally {
  await browser?.close()
  await server.close()
}

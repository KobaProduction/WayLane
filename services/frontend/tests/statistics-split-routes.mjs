// Run once from services/frontend against the exact built artifact:
// WAYLANE_VISUAL_BUILD=build node tests/statistics-split-routes.mjs
// Synthetic same-origin GETs only; no external traffic or real panel.
import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = createRequire(resolve('package.json'))
const { chromium } = require('playwright')
const { openFixtureServer } = await import(pathToFileURL(resolve('tests/fsd-visual-parity.mjs')))
const build = process.env.WAYLANE_VISUAL_BUILD
assert.ok(build, 'Set WAYLANE_VISUAL_BUILD to the exact production build directory.')
await access(resolve(build, 'index.html'))

const business = '/api/business-analytics'
const members = '/api/node-registry/analytics/summary'
const now = new Date().toISOString()
const archiveNode = { id: 21, name: 'Synthetic archive node', status: 'connected', core_id: null }
const subscription = 'e0e17137-82d5-4d68-ae98-12cccf5e5daf'
const roles = {
  owner: { id: 1, name: 'Owner', is_owner: true, permissions: {} },
  observer: { id: 2, name: 'Statistics reader', is_owner: false, permissions: { nodes: { stats: true } } },
}
const endpoints = {
  [members]: { billing_authoritative: false, traffic_kind: 'cumulative_core_traffic',
    nodes: [], registered_nodes: 0, fresh_wss_nodes: 0 },
  [business + '/traffic-ranking']: { group_by: 'subscription', direction_available: true, source: 'node_agent_xray_usage_hours',
    granularity: 'observation_utc_hour', billing_authoritative: false, period: 'hour', start: null, end: null,
    coverage_start: null, coverage_end: null, limit: 20, offset: 0, has_more: false, total_groups: 0, sample_count: 0,
    total_upload: '0', total_download: '0', total_bytes: '0', rows: [], buckets: [] },
  [business + '/catalog']: { nodes: [archiveNode], subscriptions: [{ uuid: subscription, status: 'active', online_at: now }],
    catalog_truncated: false },
  [business + '/matrix']: { rows: [], truncated: false, direction_available: false },
  [business + '/traffic-series']: { rows: [], series: [], truncated: false },
  [business + '/nodes']: { rows: [], truncated: false, direction_available: true, source: 'node_usages' },
  [business + '/devices']: { systems: [], versions: [], models: [], user_agents: [], recent: [] },
}
const pages = [
  ['/statistics/subscription-traffic', 'Subscription traffic', [business + '/traffic-ranking', members]],
  ['/statistics/subscription-archive', 'Subscription archive', [business + '/catalog', business + '/matrix']],
  ['/statistics/node-archive', 'Node archive', [business + '/catalog', business + '/nodes']],
  ['/statistics/node-status', 'Node status', [members]],
  ['/statistics/devices', 'Devices', [business + '/devices']],
]
const isAnalytics = path => path.startsWith(business + '/') || path === members

async function fixture(browser, origin, role) {
  const page = await browser.newPage({ locale: 'en-US', timezoneId: 'Europe/Moscow', viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  const seen = { reads: [], writes: [], failures: [] }
  const admin = { id: role.id, username: 'Synthetic operator', status: 'active', role }
  page.setDefaultTimeout(15_000)
  await page.addInitScript(() => {
    localStorage.setItem('token', 'synthetic-separate-statistics')
    localStorage.setItem('i18nextLng', 'en')
  })
  await page.routeWebSocket('**/*', socket => socket.close())
  page.on('pageerror', error => seen.failures.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (url.origin !== origin) {
      if (request.method() === 'GET' && url.origin === 'https://api.github.com'
        && path.toLowerCase() === '/repos/kobaproduction/waylane/releases') {
        return route.fulfill({ json: [], headers: { 'Access-Control-Allow-Origin': origin } })
      }
      return route.abort()
    }
    if (!path.startsWith('/api/')) return route.continue()
    if (!['GET', 'HEAD'].includes(request.method())) {
      seen.writes.push([request.method(), path])
      return route.abort()
    }
    if (isAnalytics(path)) seen.reads.push(url)
    if (path === '/api/admin') return route.fulfill({ json: admin })
    if (isAnalytics(path) && !Object.hasOwn(endpoints, path)) return route.fulfill({ status: 404, json: {} })
    return route.fulfill({ json: endpoints[path] ?? {} })
  })
  return { page, seen, go: path => page.goto(origin + '/#' + path, { waitUntil: 'domcontentloaded' }) }
}

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true })
const read = (page, path) => page.waitForResponse(response =>
  response.request().method() === 'GET' && new URL(response.url()).pathname === path)
const readPaths = seen => [...new Set(seen.reads.map(url => url.pathname))].sort()
const waitPath = (page, path) => page.waitForURL(url => url.hash === '#' + path)
function clean(seen, paths, label) {
  assert.deepEqual(readPaths(seen), [...paths].sort(), label + ': analytics GETs')
  assert.deepEqual(seen.writes, [], label + ': API writes')
  assert.deepEqual(seen.failures, [], label + ': page errors')
}

async function ownerPages(browser, origin) {
  for (const [path, title, expectedReads] of pages) {
    const f = await fixture(browser, origin, roles.owner)
    const pending = expectedReads.map(endpoint => read(f.page, endpoint))
    await f.go(path)
    await heading(f.page, title).waitFor()
    await Promise.all(pending)
    for (const [, name] of pages) await f.page.getByRole('link', { name, exact: true }).waitFor()
    assert.equal(await f.page.getByRole('tab', { name: 'Archive settings', exact: true }).count(), 0)
    assert.equal(await f.page.getByRole('tab', { name: 'Subscription archive', exact: true }).count(), 0)
    clean(f.seen, expectedReads, title)
    await f.page.close()
  }
}

async function landingAndRole(browser, origin) {
  const owner = await fixture(browser, origin, roles.owner)
  await owner.go('/statistics')
  await waitPath(owner.page, pages[0][0])
  await heading(owner.page, pages[0][1]).waitFor()
  await owner.page.close()
  for (const denied of ['/statistics', '/statistics/subscription-traffic', '/statistics/subscription-archive',
    '/statistics/node-archive', '/statistics/devices', '/settings/archive']) {
    const viewer = await fixture(browser, origin, roles.observer)
    const desired = read(viewer.page, members)
    await viewer.go(denied)
    await waitPath(viewer.page, '/statistics/node-status')
    await heading(viewer.page, 'Node status').waitFor()
    await desired
    assert.equal(await viewer.page.getByRole('link', { name: 'Subscription archive', exact: true }).count(), 0)
    assert.equal(await viewer.page.getByRole('link', { name: 'Archive settings', exact: true }).count(), 0)
    clean(viewer.seen, [members], 'stats-only ' + denied)
    await viewer.page.close()
  }
}

async function settingsIsolation(browser, origin) {
  const f = await fixture(browser, origin, roles.owner)
  const catalog = read(f.page, business + '/catalog')
  await f.go('/settings/archive')
  await heading(f.page, 'Archive settings').waitFor()
  await catalog
  const link = f.page.getByRole('link', { name: 'Archive settings', exact: true })
  await link.waitFor()
  assert.equal(await link.getAttribute('href'), '#/settings/archive')
  assert.equal(await f.page.getByRole('tab', { name: 'Archive settings', exact: true }).count(), 0)
  const directory = f.page.getByRole('table', { name: 'Transit nodes and chart colors' })
  const row = directory.getByRole('row').filter({ has: f.page.getByRole('rowheader', { name: archiveNode.name, exact: true }) })
  await row.getByRole('checkbox').click()
  await row.locator('input[type="color"]').fill('#345678')
  await f.page.waitForFunction(() => {
    const state = JSON.parse(localStorage.getItem('waylane:analytics-view') ?? '{}')
    return state.excludedNodes?.includes(21) && state.colors?.['21'] === '#345678'
  })
  clean(f.seen, [business + '/catalog'], 'archive settings')
  const history = read(f.page, business + '/nodes')
  await f.go('/statistics/node-archive')
  await heading(f.page, 'Node archive').waitFor()
  assert.equal(new URL((await history).url()).searchParams.get('exclude_node_ids'), '21')
  clean(f.seen, [business + '/catalog', business + '/nodes'], 'archive settings follow-through')
  await f.page.close()
}

function query(page, path, predicate) {
  return page.waitForResponse(response => {
    const url = new URL(response.url())
    return response.ok() && response.request().method() === 'GET'
      && url.pathname === path && predicate(url.searchParams)
  })
}

async function chooseOption(page, label, option) {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('listbox').getByRole('option', { name: option, exact: true }).click()
}

async function compareSelectedNodes(browser, origin) {
  const f = await fixture(browser, origin, roles.owner)
  const history = business + '/nodes'
  const unrestricted = query(f.page, history, params => !params.has('node_ids'))
  await f.go('/statistics/node-archive')
  await heading(f.page, 'Node archive').waitFor()
  await unrestricted
  const scope = f.page.getByRole('radiogroup', { name: 'Nodes to compare', exact: true })
  const all = scope.getByRole('radio', { name: 'All nodes', exact: true })
  const selected = scope.getByRole('radio', { name: 'Choose nodes', exact: true })
  assert.equal(await all.getAttribute('aria-checked'), 'true')
  const requestCount = () => f.seen.reads.filter(url => url.pathname === history).length
  const initial = requestCount()
  await selected.click()
  await f.page.getByText('Choose nodes to compare.', { exact: true }).waitFor()
  assert.equal(await selected.getAttribute('aria-checked'), 'true')
  assert.equal(requestCount(), initial, 'An explicit empty selection cannot fetch unrestricted history.')
  const chosen = query(f.page, history, params => params.get('node_ids') === '21')
  const item = f.page.getByRole('checkbox', { name: archiveNode.name, exact: true })
  await item.click()
  await chosen
  assert.equal(await item.getAttribute('aria-checked'), 'true')
  await f.page.getByRole('button', { name: 'Clear selection', exact: true }).click()
  await f.page.getByText('Choose nodes to compare.', { exact: true }).waitFor()
  assert.equal(await item.getAttribute('aria-checked'), 'false')
  assert.equal(requestCount(), initial + 1)
  await all.click()
  await f.page.getByText('Choose nodes to compare.', { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(await all.getAttribute('aria-checked'), 'true')
  clean(f.seen, [business + '/catalog', history], 'explicit node selection')
  await f.page.close()
}

async function selectArchivePeriod(browser, origin) {
  const f = await fixture(browser, origin, roles.owner)
  const matrix = business + '/matrix'
  const series = business + '/traffic-series'
  const catalog = read(f.page, business + '/catalog')
  await f.go('/statistics/subscription-archive')
  await heading(f.page, 'Subscription archive').waitFor()
  await catalog
  const focused = query(f.page, series, params => params.get('subscription_uuid') === subscription
    && params.has('start') && params.has('end') && !params.has('all_time'))
  await chooseOption(f.page, 'Subscription', subscription)
  await focused
  const seriesReadCount = () => f.seen.reads.filter(url => url.pathname === series).length
  const priorSeries = seriesReadCount()
  const allTime = query(f.page, matrix, params => params.get('subscription_uuid') === subscription
    && params.get('all_time') === 'true' && !params.has('start') && !params.has('end'))
  await chooseOption(f.page, 'Period', 'All time, no chart')
  await allTime
  await f.page.getByText('Choose a limited period to show the chart.', { exact: true }).waitFor()
  assert.equal(await f.page.getByRole('combobox', { name: 'Interval size', exact: true }).count(), 0)
  assert.equal(seriesReadCount(), priorSeries)
  const clear = query(f.page, matrix, params => params.get('all_time') === 'true' && !params.has('subscription_uuid'))
  await chooseOption(f.page, 'Subscription', 'All')
  await clear
  assert.equal(seriesReadCount(), priorSeries)
  clean(f.seen, [business + '/catalog', matrix, series], 'archive period and focus')
  await f.page.close()
}

async function rankingSelects(browser, origin) {
  const f = await fixture(browser, origin, roles.owner)
  const ranking = business + '/traffic-ranking'
  const nodeId = 'd035c65a-6554-4764-866a-123456789abc'
  await f.page.route('**/api/business-analytics/tunnel-usage?*', route => {
    const params = new URL(route.request().url()).searchParams
    assert.equal(params.get('node_uuid'), nodeId)
    assert.equal(params.get('subscription_uuid'), subscription)
    return route.fulfill({ json: { has_more: false, rows: [{ upload: '100', download: '200', device: 'Phone',
      peer_id: 'b'.repeat(32), device_id: 'device-id', configuration: 'Home', inbound: 'awg-1' }] } })
  })
  await f.page.route('**/api/business-analytics/traffic-ranking?*', route => {
    const url = new URL(route.request().url())
    f.seen.reads.push(url)
    const params = url.searchParams
    const nodeView = params.get('group_by') === 'node'
    const start = params.get('start'), end = params.get('end')
    const sample = { upload: '100', download: '200', total_bytes: '300', sample_count: 1 }
    return route.fulfill({ json: { ...endpoints[ranking], group_by: params.get('group_by'), start, end, sample_count: 1, total_groups: 1,
      total_upload: '100', total_download: '200', total_bytes: '300',
      rows: [{ ...sample, has_peers: true, id: nodeView ? nodeId : subscription, name: nodeView ? 'Studio' : 'Test plan', status: 'active' }],
      buckets: [{ ...sample, period_start: start, incomplete: true }] } })
  })
  await f.page.route('**/api/subscriptions?*', route => route.fulfill({
    json: { items: [{ uuid: subscription, note: 'Test plan' }], offset: 0, limit: 25, total: 1 },
  }))
  const initial = query(f.page, ranking, params => params.get('group_by') === 'subscription' && params.get('sort') === 'total_bytes')
  await f.go('/statistics/subscription-traffic')
  await heading(f.page, 'Subscription traffic').waitFor()
  await initial
  assert.ok(f.seen.reads.some(url => url.searchParams.get('timezone') === 'Europe/Moscow'))
  await f.page.getByRole('button', { name: 'Filters' }).click()
  const status = query(f.page, ranking, params => params.get('status') === 'active' && params.get('sort') === 'total_bytes')
  await chooseOption(f.page, 'Current subscription status', 'Active')
  await status
  await f.page.keyboard.press('Escape')
  const metric = query(f.page, ranking, params => params.get('status') === 'active' && params.get('sort') === 'download')
  await f.page.getByRole('button', { name: 'Downloaded', exact: true }).click()
  await metric
  const all = query(f.page, ranking, params => !params.has('status') && params.get('sort') === 'download')
  await f.page.getByRole('button', { name: 'Filters' }).click()
  await chooseOption(f.page, 'Current subscription status', 'All')
  await f.page.keyboard.press('Escape')
  await all
  await f.page.getByRole('button', { name: /^Test plan/ }).click()
  await f.page.getByRole('button', { name: /^Studio/ }).waitFor()
  await f.page.getByRole('button', { name: /^Studio/ }).click()
  await f.page.getByRole('button', { name: /Show peer chart Phone/ }).waitFor()
  await f.page.getByRole('button', { name: 'Compare on chart Test plan' }).click()
  await f.page.locator('input[type=color]').waitFor()
  await f.page.getByRole('button', { name: 'View separately Test plan' }).click()
  await f.page.getByRole('button', { name: /^Studio/ }).waitFor()
  assert.ok(f.seen.reads.some(url => url.searchParams.get('subscription_uuid') === subscription && url.searchParams.get('group_by') === 'node'))
  await f.page.getByRole('button', { name: 'Filters' }).click()
  await f.page.getByRole('button', { name: 'Reset', exact: true }).click()
  await f.page.getByRole('button', { name: 'Subscription', exact: true }).click()
  await f.page.getByRole('option', { name: /Test plan/ }).click()
  await f.page.keyboard.press('Escape')
  await f.page.getByRole('button', { name: 'Subscription · Test plan' }).waitFor()
  await f.page.getByRole('button', { name: /^Period ·/ }).click()
  await f.page.getByRole('button', { name: 'Custom period' }).click()
  await f.page.getByRole('button', { name: 'Apply' }).click()
  await f.page.getByRole('slider').waitFor()
  await f.page.getByRole('button', { name: 'About the data' }).click()
  assert.doesNotMatch(await f.page.getByRole('dialog').innerText(), /PasarGuard/i)
  clean(f.seen, [ranking, members], 'ranking status and metric')
  await f.page.close()
}

async function serverLoad(browser, origin) {
  const node = 'd035c65a-6554-4764-866a-123456789abc'
  const f = await fixture(browser, origin, roles.owner)
  const alternate = '704f5857-fe9f-43e8-9085-cfe86938c6a9'
  const start = new Date(Date.now() - 3600000).toISOString()
  const traffic = { upload: '100', download: '200', total_bytes: '300', sample_count: 1 }
  await f.page.route('**/api/node-registry/analytics/summary', route => route.fulfill({ json: {
    ...endpoints[members], registered_nodes: 2, nodes: [{ node_uuid: node, display_name: 'Studio', wss_fresh: true,
      machine_metrics_received_at: now, cpu_percent: 36, cpu_logical_count: 8, disk_total_bytes: 2000, disk_free_bytes: 1500,
      memory_total_bytes: 1000, memory_available_bytes: 500, load_1: 1.5, total_uplink: '100', total_downlink: '200' },
      { node_uuid: alternate, display_name: 'Offline', wss_fresh: false, total_uplink: '0', total_downlink: '0' }],
  } }))
  await f.page.route('**/api/business-analytics/traffic-ranking?*', route => {
    const selected = new URL(route.request().url()).searchParams.get('node_uuid')
    if (selected === alternate) return route.fulfill({ json: endpoints[business + '/traffic-ranking'] })
    assert.equal(selected, node)
    return route.fulfill({ json: { ...endpoints[business + '/traffic-ranking'], total_groups: 1, sample_count: 1,
      total_upload: '100', total_download: '200', total_bytes: '300', start, end: now, rows: [
        { ...traffic, has_peers: true, id: subscription, name: 'Studio plan' }], buckets: [{ ...traffic, period_start: start, incomplete: true }] } })
  })
  await f.page.route('**/api/business-analytics/tunnel-usage?*', route => {
    const params = new URL(route.request().url()).searchParams
    assert.equal(params.get('node_uuid'), node)
    assert.equal(params.get('subscription_uuid'), subscription)
    return route.fulfill({ json: { has_more: false, rows: [{ ...traffic, device: 'Laptop', peer_id: 'a'.repeat(32),
      device_id: 'device-id', configuration: 'Office', inbound: 'wg-1' }] } })
  })
  try {
    await f.go('/statistics/node-status')
    await f.page.getByRole('button', { name: 'Studio 36% 50%' }).waitFor()
    assert.equal(await f.page.getByText('36%', { exact: true }).count(), 2)
    assert.equal(await f.page.getByText('25%', { exact: true }).count(), 0)
    await f.page.getByRole('slider').press('Home')
    assert.ok(!(await f.page.getByRole('slider').getAttribute('aria-valuetext')).includes('UTC'))
    await f.page.getByRole('radio', { name: 'Lines', exact: true }).click()
    await f.page.getByRole('button', { name: /^Studio plan/ }).click()
    await f.page.getByText('Office / wg-1').waitFor()
    for (const width of [1440, 360]) {
      await f.page.setViewportSize({ width, height: 860 })
      assert.ok(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Statistics overflow at ' + width)
    }
    const filtered = f.page.waitForRequest(request => new URL(request.url()).searchParams.get('peer_id') === 'a'.repeat(32))
    await f.page.getByRole('button', { name: /Show peer chart Laptop/ }).click()
    const params = new URL((await filtered).url()).searchParams
    assert.equal(params.get('node_uuid'), node)
    assert.equal(params.get('subscription_uuid'), subscription)
    await f.page.getByRole('slider').waitFor()
    await f.page.getByRole('button', { name: /Laptop · wg-1 · Peer aaaaaaaa/ }).click()
    await f.page.getByRole('button', { name: /^Studio plan/ }).waitFor()
    await f.page.getByRole('button', { name: /Offline/ }).first().click()
    await f.page.getByText('No traffic recorded for this period').waitFor()
    assert.equal(new URL(f.page.url().split('#')[1], origin).searchParams.get('node'), alternate)
    assert.deepEqual(f.seen.failures, [])
  } finally { await f.page.close() }
}

const server = await openFixtureServer({ server: { host: '127.0.0.1', port: 0, open: false } })
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined })
  await serverLoad(browser, origin)
  console.log('Server load, traffic and tunnel drill-down passed.')
  await ownerPages(browser, origin)
  await landingAndRole(browser, origin)
  await settingsIsolation(browser, origin)
  console.log('Statistics route scoping, owner and stats-only navigation, and local archive settings passed.')
  await compareSelectedNodes(browser, origin)
  console.log('Node archive All/None/Subset control and exact node scope passed.')
  await selectArchivePeriod(browser, origin)
  console.log('Subscription archive shared Select, all-time query and bounded-series suppression passed.')
  await rankingSelects(browser, origin)
  console.log('Measured subscription ranking status/reset and sort requests passed.')
} finally {
  await browser?.close()
  await server.close()
}

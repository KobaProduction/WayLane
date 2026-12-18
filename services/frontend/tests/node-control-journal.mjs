// Run on a production build: WAYLANE_VISUAL_BUILD=build node tests/node-control-journal.mjs
// Origin-local synthetic API. No real nodes, event data, auth tokens, or network writes.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const when = new Date('2026-12-18T18:00:00Z')
const left = '073608d0-76ea-4dcf-b24a-457143644caf'
const right = '825057b9-ea9e-4d26-b680-1cb772738a61'
const owner = { id: 1, username: 'operator-ux-fixture', status: 'active', role: { id: 1, is_owner: true, permissions: {} } }
const logsOnly = { id: 2, username: 'event-only-fixture', status: 'active', role: { id: 3, is_owner: false, permissions: { nodes: { logs: true } } } }
const nodes = [{ node_uuid: left, display_name: 'Synthetic Alpha' }, { node_uuid: right, display_name: 'Synthetic Beta' }]
const directory = '/api/node-registry/nodes'
const readEventPath = node => directory + '/' + node + '/events'
const record = (event_uuid, timestamp, kind, status, core_id, generation) => ({ event_uuid, timestamp, kind, status, core_id, generation })
const recent = record('evt-one', '2026-12-18T17:56:00Z', 'xray_result', 'error', 'xray/default', 21)
const events = [
  recent,
  record('evt-two', '2026-12-18T17:00:00', 'connected', 'connected', null, 13),
  record('evt-three', '2026-12-18T16:59:59Z', 'node_error', 'error', 'blazecore/default', 19),
  record('evt-four', '2026-12-16T18:20:00Z', 'approved', 'accepted', null, null),
]
const dictionary = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const { controlJournal: labels, eventTable } = dictionary.nodes

async function fixture(browser, origin, admin = owner) {
  const page = await browser.newPage({ locale: 'en-US', timezoneId: 'Europe/Moscow', serviceWorkers: 'block', acceptDownloads: true })
  page.setDefaultTimeout(20000)
  await page.clock.setFixedTime(when)
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'en'))
  await page.routeWebSocket('**/*', socket => socket.close())
  const state = { failDirectory: false, failEvents: false, noNodes: false }
  const reads = []
  const writes = []
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const { pathname, search, origin: destination } = new URL(request.url())
    if (origin !== destination) return route.abort()
    if (!pathname.startsWith('/api/')) return route.continue()
    if (!['GET', 'HEAD'].includes(request.method())) {
      writes.push(pathname)
      return route.abort()
    }
    reads.push({ pathname, search })
    if (pathname === '/api/admin') return route.fulfill({ json: admin })
    if (pathname === directory) {
      if (state.failDirectory) return route.fulfill({ status: 503, json: { detail: 'Synthetic directory outage' } })
      return route.fulfill({ json: { nodes: state.noNodes ? [] : nodes } })
    }
    if (pathname === readEventPath(left)) {
      if (state.failEvents) return route.fulfill({ status: 503, json: { detail: 'Synthetic event outage' } })
      return route.fulfill({ json: { node_uuid: left, events } })
    }
    if (pathname === readEventPath(right)) return route.fulfill({ json: { node_uuid: right, events: [] } })
    return route.fulfill({ json: {} })
  })
  return { page, state, reads, writes, errors, url: query => origin + '/#/nodes/logs' + (query ? '?' + query : '') }
}

const eventRows = f => f.page.getByRole('table', { name: eventTable.table, exact: true }).locator('tbody tr')
function eventReads(f) {
  return f.reads.filter(read => read.pathname.endsWith('/events'))
}

async function boundedFiltersAndExport(f) {
  const { page } = f
  await page.goto(f.url(`node=${left}&category=all&period=24h`))
  const note = page.getByRole('note', { name: labels.scopeLabel })
  await note.getByText('At most the latest 500 control events.', { exact: false }).waitFor()
  await note.getByText('3 of 4 loaded events match.', { exact: false }).waitFor()
  assert.equal(await eventRows(f).count(), 3)
  await page.getByLabel(labels.periodLabel).selectOption('1h')
  await note.getByText('2 of 4 loaded events match.', { exact: false }).waitFor()
  await page.getByLabel(labels.resultLabel).selectOption('error')
  await note.getByText('1 of 4 loaded events match.', { exact: false }).waitFor()
  await page.getByRole('textbox', { name: labels.search }).fill('xray')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: labels.export, exact: true }).click()
  const file = await download
  assert.match(file.suggestedFilename(), /^waylane-node-control-events-/)
  const stream = await file.createReadStream()
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).toString('utf8'), `${recent.timestamp} | xray_result | xray/default | 21 | error`)
  assert.deepEqual(eventReads(f), [{ pathname: readEventPath(left), search: '?limit=500' }])
  await page.getByRole('textbox', { name: labels.search }).fill('nothing-matches')
  await page.getByText(labels.noMatches, { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: labels.export, exact: true }).isDisabled(), true)
  assert.equal(await page.getByRole('link', { name: labels.backToNode }).getAttribute('href'),
    `#/nodes/registry/${left}?tab=diagnostics`)
}

async function staleAndNodeChange(f) {
  const { page, state } = f
  await page.goto(f.url(`node=${left}&category=all`))
  await eventRows(f).first().waitFor()
  state.failEvents = true
  await page.getByRole('button', { name: labels.refresh, exact: true }).click()
  await page.getByRole('alert').filter({ hasText: labels.staleSnapshot }).waitFor()
  assert.equal(await eventRows(f).count(), 4)
  assert.equal(await page.getByRole('button', { name: labels.export, exact: true }).isDisabled(), true)
  await page.getByLabel(labels.node, { exact: true }).selectOption(right)
  await page.getByText(labels.emptySnapshot, { exact: true }).waitFor()
  assert.equal(await eventRows(f).count(), 0)
  assert.equal(await page.getByText(labels.staleSnapshot, { exact: true }).count(), 0)
  // The shared ofetch GET transport retries a 503 once; no old-node read may occur after the switch.
  assert.deepEqual(eventReads(f).map(entry => entry.pathname), [
    readEventPath(left), readEventPath(left), readEventPath(left), readEventPath(right),
  ])
}

async function exactUuidScope(f) {
  const { page, reads } = f
  await page.goto(f.url('category=all'))
  const uuid = page.getByRole('textbox', { name: eventTable.nodeId })
  await page.getByText(eventTable.nodeIdHint, { exact: true }).waitFor()
  await uuid.fill('not-a-node')
  await uuid.press('Enter')
  await page.getByText(eventTable.nodeIdInvalid, { exact: true }).waitFor()
  await uuid.fill(left.toUpperCase())
  await uuid.press('Enter')
  await eventRows(f).first().waitFor()
  assert.equal(reads.filter(read => read.pathname === directory).length, 0)
  assert.deepEqual(eventReads(f), [{ pathname: readEventPath(left), search: '?limit=500' }])
  assert.equal(await page.getByRole('link', { name: labels.backToNode }).count(), 0)
}

async function directoryRetryAndEmpty(f) {
  const { page, state } = f
  state.failDirectory = true
  state.noNodes = true
  await page.goto(f.url())
  const retry = page.getByRole('button', { name: dictionary.catalogFeedback.retry, exact: true })
  await retry.waitFor()
  state.failDirectory = false
  await retry.press('Enter')
  await page.getByText(eventTable.noServers, { exact: true }).waitFor()
  assert.equal(await page.getByLabel(labels.node, { exact: true }).isDisabled(), true)
  assert.deepEqual(eventReads(f), [])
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
  const run = async (label, check, admin) => {
    const f = await fixture(browser, origin, admin)
    await check(f)
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.errors, [])
    await f.page.close()
    console.log('PASS ' + label)
  }
  await run('bounded event scope, period/result/search, filtered export and diagnostics link', boundedFiltersAndExport)
  await run('failed refresh is stale and not exported; selecting a different node clears old rows', staleAndNodeChange)
  await run('logs-only lookup accepts exactly a valid UUID and never reads the node directory', exactUuidScope, logsOnly)
  await run('directory failure retry is distinct from an authoritative empty directory', directoryRetryAndEmpty)
} finally {
  await browser?.close()
  await server.close()
}

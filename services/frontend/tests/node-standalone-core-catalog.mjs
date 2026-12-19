// Run from services/frontend on the frozen production bundle:
// WAYLANE_VISUAL_BUILD=build node tests/node-standalone-core-catalog.mjs
// All operator data and responses are synthetic. No external API or mutation can run.
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const build = process.env.WAYLANE_VISUAL_BUILD
assert.ok(build, 'Set WAYLANE_VISUAL_BUILD to the exact production bundle.')
await access(resolve(build, 'index.html'))
const dictionary = JSON.parse(await readFile(resolve(build, 'statics/locales/en.json'), 'utf8'))
const { details, workspace } = dictionary.nodes
const coreLabels = dictionary.nodeCoreVersions
const label = key => dictionary[key] ?? key.split('.').reduce((value, part) => value?.[part], dictionary)
const directory = '/api/node-registry/nodes'
const stamp = new Date().toISOString()
const instance = '3912d836-a69e-442f-97bb-4bdb43673ec1'
const otherId = 'c0d6423e-c50e-439e-ac25-94e3dadd496a'
const missingId = '4c4a2940-d7e0-4ed1-aa2e-6cfdfb98ac5d'
const info = { id: 903, name: 'Synthetic archived peer config', type: 'wg' }
const common = {
  status: 'approved', node_version: '0.1.0', node_image: null, observed_ip: null,
  reported_ipv6: null, last_seen_at: stamp, machine_metrics: null,
}
const primaryRow = {
  ...common, node_uuid: instance, display_name: 'Synthetic Eastern node', reported_ipv4: '192.0.2.21',
  connection_mode: 'discovery', node_version: '0.1.0-dev.20261219.2',
  machine_metrics: { agent_version: '0.1.0-dev.20261219.1', internal_ips: ['192.168.65.3', 'fd00::3'],
    memory_total_bytes: 4096, load_1: 0.3, cpu_logical_count: 2 },
  capabilities: ['core.runtime.v1', 'xray.protobuf.binary', 'xray.official-release-install.v1', 'blazecore.private-socks.v1',
    'blazecore.replacement.v1', 'awg.protobuf.binary'],
}
const secondRow = {
  ...common, node_uuid: otherId, display_name: 'Synthetic Classic registration', reported_ipv4: '192.0.2.38',
  connection_mode: 'classic', capabilities: ['xray.protobuf.binary'],
}
const allRows = [primaryRow, secondRow]
const owner = { id: 1, username: 'owner-fixture', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
const viewer = {
  id: 2, username: 'viewer-fixture', status: 'active',
  role: { id: 2, name: 'Node viewer', is_owner: false, permissions: { nodes: { read: true }, cores: { read: true } } },
}
const noAccess = { id: 3, username: 'no-server-fixture', status: 'active', role: { id: 3, name: 'No node access', is_owner: false, permissions: {} } }
const detail = id => directory + '/' + id
const routeTo = id => '/nodes/registry/' + id
const legacySubnets = '/api/system/wireguard/subnets'
const legacyMetadata = '/api/cores/legacy'

const ok = value => ({ status: 200, json: value })
const notFound = { status: 404, json: { detail: 'Synthetic record not found' } }
const forbidden = { status: 403, json: { detail: 'Synthetic operation forbidden' } }
const summary = {
  nodes: allRows.map(({ node_uuid }) => ({ node_uuid, wss_fresh: true, last_seen_at: stamp })),
  fresh_wss_nodes: allRows.length,
}
const catalogue = {
  catalog_revision: '2'.repeat(64), observed_at: stamp, status: 'ready',
  channels: { stable: 'not_published', prerelease: 'not_published', nightly: 'not_published' }, releases: [],
}
const xray = {
  configured: true, generation: 3, applied_generation: 3, runtime_status: 'running', reported_at: stamp,
}
const blaze = { configured: false, generation: 0, applied_generation: null, reported_at: null }

function isRetiredNodeControl(url) {
  return /^\/api\/node-registry\/nodes\/[^/]+\/(?:operation|registries)(?:\/|$)/.test(url.pathname)
}

function isLegacyControl(url) {
  return url.pathname === legacySubnets || /^\/api\/node-registry\/nodes\/[^/]+\/(?:awg|wireguard|amneziavpn)(?:\/|$)/i.test(url.pathname)
    || (url.pathname === '/api/cores' && /^(?:wg|wireguard|amnezia)/i.test(url.searchParams.get('type') ?? ''))
}

function detailAnswer(path, state) {
  const match = allRows.find(row => path === detail(row.node_uuid))
  if (!match) return null
  return ok(state.wrongUuid ? secondRow : match)
}

function engineAnswer(url, state) {
  const node = allRows.find(row => url.pathname.startsWith(detail(row.node_uuid) + '/'))
  if (!node) return notFound
  const path = url.pathname.substring(detail(node.node_uuid).length)
  if (path === '/core-releases' && ['xray', 'blazecore'].includes(url.searchParams.get('engine'))) return ok(catalogue)
  if (path === '/xray') return ok(xray)
  if (path === '/blazecore') return ok(blaze)
  if (['/xray/release-install', '/blazecore/replacement', '/blazecore/profile', '/blazecore/access'].includes(path)) return ok(null)
  state.unexpected.push(url.pathname + url.search)
  return notFound
}

function apiAnswer(url, state) {
  const path = url.pathname
  if (path === '/api/admin') return ok(state.actor)
  if (path === '/api/node-registry/analytics/summary') return state.actor === owner ? ok(summary) : forbidden
  if (path === directory) return state.actor === noAccess ? forbidden : ok({ nodes: allRows })
  if (path.startsWith(directory + '/')) {
    if (state.actor === noAccess) return forbidden
    if (path === detail(missingId)) return notFound
    return detailAnswer(path, state) ?? engineAnswer(url, state)
  }
  if (path === legacyMetadata) return state.actor !== noAccess ? ok({ cores: [info], total: 1 }) : forbidden
  if (path === '/api/cores/server-assignments') return ok({ assignments: [
    { ...xray, action: 'deploy', node_uuid: instance, engine: 'xray', core_version: '26.11.9', config_id: null, name: null },
  ] })
  if (path === '/api/core-configurations/blazecore/catalog-page') return ok({ items: [], next_offset: null })
  if (path === '/api/cores/simple' || path === '/api/cores') return ok({ cores: [], total: 0 })
  return ok({})
}

async function fixture(browser, origin, actor) {
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  page.setDefaultTimeout(18000)
  const state = { actor, wrongUuid: false, reads: [], writes: [], forbidden: [], unexpected: [], pageErrors: [] }
  await page.addInitScript(() => {
    localStorage.setItem('token', 'synthetic-server-browser-only')
    localStorage.setItem('i18nextLng', 'en')
  })
  page.on('pageerror', error => state.pageErrors.push(error.message))
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      // The independent app-shell update badge receives a synthetic local response.
      if (url.origin === 'https://api.github.com' && request.method() === 'GET'
        && url.pathname.toLowerCase() === '/repos/kobaproduction/waylane/releases') {
        return route.fulfill({ json: [], headers: { 'Access-Control-Allow-Origin': origin } })
      }
      state.forbidden.push(request.method() + ' ' + url.origin)
      return route.abort()
    }
    if (isLegacyControl(url) || isRetiredNodeControl(url) || url.pathname.startsWith('/sub/') || url.pathname.startsWith('/api/subscriptions')) {
      state.forbidden.push(request.method() + ' ' + url.pathname)
      return route.abort()
    }
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (request.method() !== 'GET') {
      state.writes.push(request.method() + ' ' + url.pathname)
      return route.abort()
    }
    state.reads.push(url.pathname)
    return route.fulfill(apiAnswer(url, state))
  })
  return { page, state, goto: path => page.goto(origin + '/#' + path, { waitUntil: 'domcontentloaded' }) }
}

const list = page => page.getByRole('region', { name: 'Node list', exact: true })
const named = (page, name) => page.getByRole('heading', { name, exact: true })
const row = (page, item) => list(page).getByRole('link', { name: item.display_name, exact: true })
const inventory = page => page.getByRole('region', { name: workspace.cores, exact: true })
const versions = page => page.getByRole('region', { name: coreLabels.title, exact: true })
const observeGet = (page, path) => page.waitForResponse(response =>
  response.request().method() === 'GET' && new URL(response.url()).pathname === path)
const nodeReads = state => state.reads.filter(path => path === directory || path.startsWith(directory + '/'))

async function openByPointerAndKeyboard({ page, state, goto }) {
  await goto('/nodes?status=approved')
  await named(page, 'Nodes').waitFor()
  await row(page, primaryRow).waitFor()
  await row(page, secondRow).waitFor()
  await list(page).getByText('0.1.0-dev.20261219.2', { exact: true }).waitFor()
  await list(page).getByText('0.1.0-dev.20261219.1', { exact: true }).waitFor()
  await list(page).getByText('Xray 26.11.9', { exact: true }).waitFor()
  await list(page).locator('summary').first().click()
  await list(page).getByText('fd00::3', { exact: true }).waitFor()
  const before = nodeReads(state).length
  const [detailRead] = await Promise.all([
    observeGet(page, detail(instance)),
    row(page, primaryRow).click(),
  ])
  assert.equal(detailRead.status(), 200)
  await named(page, primaryRow.display_name).waitFor()
  assert.match(new URL(page.url()).hash, new RegExp('/' + instance + '\\?returnStatus=approved$'))
  await page.getByText(primaryRow.reported_ipv4, { exact: true }).waitFor()
  assert.equal(await named(page, secondRow.display_name).count(), 0)
  assert.equal(await inventory(page).count(), 0, 'Detailed controls belong to settings.')
  assert.equal(await page.locator('#server-engine').count(), 0)
  await page.getByRole('combobox', { name: label('core.configuration'), exact: true }).waitFor()
  assert.deepEqual(nodeReads(state).slice(before), [detail(instance)])
  const back = page.getByRole('link', { name: details.back, exact: true })
  assert.equal(await back.getAttribute('href'), '#/nodes?status=approved')
  await back.click()
  await list(page).getByLabel(label('listView'), { exact: true }).click()
  await list(page).getByText(label('usageLabel'), { exact: true }).waitFor()
  const second = row(page, secondRow)
  await second.focus()
  await Promise.all([observeGet(page, detail(otherId)), page.keyboard.press('Enter')])
  await named(page, secondRow.display_name).waitFor()
  await page.locator('#server-version').waitFor()
  assert.equal(await page.locator('#server-config').count(), 0)

  assert.equal(await named(page, primaryRow.display_name).count(), 0)
  assert.equal(await page.getByText(primaryRow.reported_ipv4, { exact: true }).count(), 0)
}

async function settingsOnlyOffersSupportedEngines({ page, state, goto }) {
  await goto(routeTo(instance))
  await named(page, primaryRow.display_name).waitFor()
  const sections = page.getByRole('navigation', { name: details.tabsTitle, exact: true })
  await sections.getByRole('link', { name: workspace.settings, exact: true }).click()
  const configuration = page.getByRole('navigation', { name: workspace.settings, exact: true })
  const cores = configuration.getByRole('link', { name: workspace.cores, exact: true })
  assert.match(await cores.getAttribute('href'), /[?&]tab=cores$/)
  const controls = inventory(page).getByRole('table')
  const rows = controls.locator('tbody tr')
  await rows.filter({ hasText: 'Xray' }).getByText(workspace.reportedRunning, { exact: true }).waitFor()
  await rows.filter({ hasText: 'BlazeCore' }).getByText(workspace.notConfigured, { exact: true }).waitFor()
  assert.deepEqual(await rows.locator('td:first-child').allTextContents(), ['Xray', 'BlazeCore'])
  await configuration.getByRole('link', { name: coreLabels.title, exact: true }).click()
  await versions(page).waitFor()
  assert.equal(await versions(page).getByRole('combobox', { name: coreLabels.engine, exact: true }).count(), 0)
  assert.equal(await page.locator('a[href="#/nodes/wireguard"]').count(), 0)
  assert.equal(await configuration.locator('a[href*="tab=registry"]').count(), 0)
  assert.equal(await configuration.getByRole('link', { name: 'Updates', exact: true }).count(), 0)
  assert.equal(await configuration.getByRole('link', { name: 'Image registry', exact: true }).count(), 0)
  assert.equal(nodeReads(state).includes(directory), false, 'Scoped detail must not download the registry table.')
}

async function readOnlyAndExactScope({ page, state, goto }) {
  await goto(routeTo(instance) + '?tab=cores')
  await inventory(page).getByRole('row').filter({ hasText: 'BlazeCore' }).waitFor()
  assert.equal(await inventory(page).getByRole('link', { name: workspace.manage, exact: true }).count(), 0)
  await goto(routeTo(instance) + '?tab=core-versions')
  await versions(page).waitFor()
  assert.equal(await versions(page).getByRole('button', { name: coreLabels.install, exact: true }).count(), 0)
  assert.equal(state.reads.includes('/api/node-registry/analytics/summary'), false)
  assert.equal(state.reads.includes(directory), false)
  await goto(routeTo(missingId))
  await page.getByText(details.notFound, { exact: true }).waitFor()
  assert.equal(await inventory(page).count(), 0)
  assert.deepEqual(nodeReads(state).filter(path => path.startsWith(detail(missingId))), [detail(missingId)])
  state.wrongUuid = true
  const badRead = observeGet(page, detail(instance))
  await goto(routeTo(instance))
  assert.equal((await badRead).status(), 200)
  // A response under another UUID cannot be accepted as this server, even if the HTTP status was 200.
  await page.getByRole('alert').filter({ hasText: label('nodes.details.loadFailed') }).waitFor()
  assert.equal(await named(page, secondRow.display_name).count(), 0)
  assert.equal(await inventory(page).count(), 0)
}

async function permissionDenialPreventsRequests({ page, state, goto }) {
  await goto(routeTo(instance))
  await page.waitForURL(/#\/settings(?:\/|$)/)
  assert.equal(await named(page, primaryRow.display_name).count(), 0)
  assert.deepEqual(nodeReads(state), [])
}

async function retiredBookmarkKeepsMetadataReadOnly({ page, state, goto }) {
  await goto(routeTo(instance) + '?tab=registry')
  await named(page, primaryRow.display_name).waitFor()
  await inventory(page).getByRole('row').filter({ hasText: 'Xray' }).waitFor()
  assert.equal(await page.locator('main a[href*="tab=registry"]').count(), 0)
  await goto('/nodes/wireguard')
  await page.waitForURL(/#\/nodes$/)
  await named(page, 'Nodes').waitFor()
  await goto('/nodes/cores?engine=legacy')
  const archived = page.getByText(info.name, { exact: true }).locator('../..')
  await archived.waitFor()
  assert.equal(await archived.getByRole('button').count(), 0)
  assert.equal(await archived.getByRole('link').count(), 0)
  const picker = page.getByRole('group', { name: dictionary.nodes.infrastructure.catalogEngineNav, exact: true })
  assert.equal(await picker.count(), 0)
  await page.getByRole('link', { name: dictionary.serverCore.library, exact: true }).last().waitFor()
  assert.ok(state.reads.includes(legacyMetadata))
}

async function runtimeActionsRequireConfirmation({ page, state, goto }) {
  await goto('/nodes')
  await list(page).getByText('Xray 26.11.9', { exact: true }).waitFor()
  const actions = list(page).getByRole('button', { name: dictionary.nodes.actions, exact: true }).first()
  for (const action of ['restart', 'reset']) {
    if (!await page.getByRole('menu').isVisible()) await actions.click()
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitem', { name: dictionary.runtime.logs, exact: true }).waitFor()
    await menu.getByRole('menuitem', { name: dictionary.runtime[action], exact: true }).click()
    const dialog = page.getByRole('alertdialog')
    await dialog.getByText(/Synthetic Eastern node/).waitFor()
    await dialog.getByRole('button', { name: dictionary.cancel, exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(state.writes, [])
  }
}

const cases = [
  [runtimeActionsRequireConfirmation, owner],
  [openByPointerAndKeyboard, owner], [settingsOnlyOffersSupportedEngines, owner],
  [readOnlyAndExactScope, viewer], [permissionDenialPreventsRequests, noAccess], [retiredBookmarkKeepsMetadataReadOnly, owner],
]
const server = await openFixtureServer({})
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined })
  for (const [run, actor] of cases) {
    const f = await fixture(browser, origin, actor)
    try {
      await run(f)
      assert.deepEqual(f.state.forbidden, [], 'No legacy or retired per-node control reads, live records, or external traffic.')
      assert.deepEqual(f.state.unexpected, [], 'No extra Node control requests.')
      assert.deepEqual(f.state.writes, [], 'No writes were attempted.')
      assert.deepEqual(f.state.pageErrors, [])
      console.log('PASS', run.name)
    } finally { await f.page.close() }
  }
} finally {
  await browser?.close()
  await server.close()
}

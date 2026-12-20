// Run from services/frontend on the frozen production bundle:
// WAYLANE_VISUAL_BUILD=build node tests/node-standalone-core-catalog.mjs
// All operator data and responses are synthetic. No external API or mutation can run.
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'
import { chooseSharedSelect, closeSharedSelect, openSharedSelect } from './shared-core-select-fixture.mjs'

const build = process.env.WAYLANE_VISUAL_BUILD
assert.ok(build, 'Set WAYLANE_VISUAL_BUILD to the exact production bundle.')
await access(resolve(build, 'index.html'))
const dictionary = JSON.parse(await readFile(resolve(build, 'statics/locales/en.json'), 'utf8'))
const { details } = dictionary.nodes
const label = key => dictionary[key] ?? key.split('.').reduce((value, part) => value?.[part], dictionary)
const directory = '/api/node-registry/nodes'
const stamp = new Date().toISOString()
const instance = '3912d836-a69e-442f-97bb-4bdb43673ec1'
const shared = { id: 'f4c8246e-b856-4d12-9906-34b616df25e3', name: 'Two listeners', revision: 3, editor_format: 'json-v1',
  xray_compatible: true, native_summary: { listener_count: 2, names: ['red', 'blue'] } }
const sharedApi = '/api/core-configurations/blazecore/' + shared.id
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
  capabilities: ['core.runtime.v1', 'core.power.v2', 'core.prepare.v1', 'core.prepare-config.v1',
    'xray.protobuf.binary', 'xray.official-release-install.v1', 'blazecore.private-socks.v1',
    'blazecore.native-config', 'blazecore.document.v1', 'blazecore.swap.v1', 'awg.protobuf.binary'],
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
  if (path === '/core-releases' && url.searchParams.get('engine') === 'xray') return ok(state.catalogue ?? catalogue)
  if (path === '/blazecore/releases' && state.blaze) return ok(state.blaze)
  if (path === '/runtime/switch' && state.lostReply && state.switchRequest) {
    return ok({ engine: 'xray', version: '26.11.9', generation: 4, operation_id: operation,
      request_id: state.switchRequest.request_id, status: 'restored' })
  }
  if (path === '/runtime/progress/stream') return { status: 200, contentType: 'text/event-stream', body: 'event: core.ready\ndata: {}\n\n' }
  if (path === '/xray') return ok({ ...xray, ...state.assignment })
  if (path === '/xray/release-install') return ok(state.receipt ?? null)
  if (path === '/blazecore') return ok(blaze)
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
    { ...xray, action: 'deploy', node_uuid: instance, engine: 'xray', core_version: '26.11.9', config_id: null, name: null, ...state.assignment },
  ] })
  if (path === sharedApi) return ok(shared)
  if (path === sharedApi + '/assignments' && url.searchParams.get('include_xray') === 'true') return ok({
    items: [], targets: [], blocked: [],
    xray: { config_id: shared.id, revision: shared.revision, compatible: true, nodes: [
      { node_uuid: instance, display_name: primaryRow.display_name, source_revision: null, runtime_status: 'running', ready: true },
      { node_uuid: otherId, display_name: secondRow.display_name, source_revision: 2, runtime_status: 'pending', ready: false },
    ] },
  })
  if (path === '/api/core-configurations/blazecore/catalog-page') return ok({ items: state.shared ? [shared] : [], next_offset: null })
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
      if (state.upgrade && url.pathname.startsWith(detail(instance) + '/xray/release-install')) {
        return replyToUpgrade(route, state, url.pathname)
      }
      if (state.assignment && url.pathname === detail(instance) + '/runtime/enable') {
        state.enableRequest = request.postDataJSON()
        return route.fulfill({ status: 409, json: { detail: { code: 'stale_generation' } } })
      }
      if (state.assignment && url.pathname === detail(instance) + '/runtime/switch') {
        state.switchRequest = request.postDataJSON()
        if (state.lostReply) return route.abort()
        return route.fulfill({ status: 409, json: { detail: { code: 'rollback_unavailable' } } })
      }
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
const inventory = page => page.locator('#server-engine')
const observeGet = (page, path) => page.waitForResponse(response =>
  response.request().method() === 'GET' && new URL(response.url()).pathname === path)
const nodeReads = state => state.reads.filter(path => path === directory || path.startsWith(directory + '/'))

async function checkInventorySummary(page) {
  const overview = list(page)
  await overview.getByText(primaryRow.machine_metrics.agent_version, { exact: true }).first().waitFor({ state: 'attached' })
  const content = await overview.innerText()
  assert.ok(content.includes(primaryRow.reported_ipv4))
  assert.ok(content.includes(primaryRow.machine_metrics.agent_version))
  assert.ok(content.includes('Xray 26.11.9'))
  for (const hidden of [primaryRow.node_version, dictionary.serverInfo.internal, ...primaryRow.machine_metrics.internal_ips]) {
    assert.ok(!(await overview.textContent()).includes(hidden), hidden + ' must not appear in the inventory')
  }
}

async function openByPointerAndKeyboard({ page, state, goto }) {
  await goto('/nodes?status=approved')
  await named(page, 'Nodes').waitFor()
  await row(page, primaryRow).waitFor()
  await row(page, secondRow).waitFor()
  await checkInventorySummary(page)
  const before = nodeReads(state).length
  const [detailRead] = await Promise.all([
    observeGet(page, detail(instance)),
    row(page, primaryRow).click(),
  ])
  assert.equal(detailRead.status(), 200)
  await named(page, primaryRow.display_name).waitFor()
  assert.match(new URL(page.url()).hash, new RegExp('/' + instance + '\\?returnStatus=approved$'))
  await page.getByText(primaryRow.reported_ipv4, { exact: true }).waitFor()
  const internal = page.getByRole('region', { name: dictionary.serverInfo.internal, exact: true })
  await internal.waitFor()
  assert.deepEqual(await internal.getByRole('listitem').allTextContents(), primaryRow.machine_metrics.internal_ips)
  const external = page.getByRole('region', { name: dictionary.serverInfo.external, exact: true })
  assert.deepEqual(await external.getByRole('listitem').allTextContents(), [primaryRow.reported_ipv4])
  assert.ok(!(await page.locator('body').innerText()).includes(dictionary.nodes.workspace.connectionLabel + ':'))
  assert.equal(await named(page, secondRow.display_name).count(), 0)
  await inventory(page).waitFor()
  await page.getByRole('combobox', { name: label('core.configuration'), exact: true }).waitFor()
  assert.deepEqual(nodeReads(state).slice(before), [detail(instance), detail(instance) + '/core-releases'])
  const back = page.getByRole('link', { name: details.back, exact: true })
  assert.equal(await back.getAttribute('href'), '#/nodes?status=approved')
  await back.click()
  await list(page).getByLabel(label('listView'), { exact: true }).click()
  await list(page).getByText(label('usageLabel'), { exact: true }).waitFor()
  await checkInventorySummary(page)
  const second = row(page, secondRow)
  await second.focus()
  await Promise.all([observeGet(page, detail(otherId)), page.keyboard.press('Enter')])
  await named(page, secondRow.display_name).waitFor()
  await page.locator('#server-version').waitFor()
  await page.getByText(dictionary.runtime.updateNode, { exact: true }).waitFor()
  assert.ok(await page.getByRole('button', { name: dictionary.runtime.install, exact: true }).isDisabled())

  assert.equal(await named(page, primaryRow.display_name).count(), 0)
  assert.equal(await page.getByText(primaryRow.reported_ipv4, { exact: true }).count(), 0)
}

async function settingsOnlyOffersSupportedEngines({ page, state, goto }) {
  await goto(routeTo(instance))
  await named(page, primaryRow.display_name).waitFor()
  const sections = page.getByRole('navigation', { name: details.tabsTitle, exact: true })
  await sections.getByRole('link', { name: details.tabs.overview, exact: true }).waitFor()
  assert.equal(await sections.getByRole('link').count(), 3)
  await inventory(page).getByText('Xray', { exact: true }).waitFor()
  await page.locator('#server-version').waitFor()
  await page.locator('#server-config').waitFor()
  assert.equal(await page.locator('a[href*="tab=tls"], a[href*="tab=registry"], a[href*="tab=core-versions"]').count(), 0)
  assert.ok(!state.reads.includes(detail(instance) + '/blazecore'))
  assert.equal(nodeReads(state).includes(directory), false, 'Scoped detail must not download the registry table.')
}

async function readOnlyAndExactScope({ page, state, goto }) {
  await goto(routeTo(instance) + '?tab=cores')
  await inventory(page).waitFor()
  assert.ok(await inventory(page).isDisabled())
  await goto(routeTo(instance) + '?tab=core-versions')
  assert.ok(await page.locator('#server-version').isDisabled())
  assert.ok(await page.locator('#server-config').isDisabled())
  assert.equal(await page.getByRole('button', { name: dictionary.runtime.install, exact: true }).count(), 0)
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
  await inventory(page).getByText('Xray', { exact: true }).waitFor()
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
  for (const action of ['restart', 'disable']) {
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

async function sharedEditorReview({ page, state, goto }) {
  state.shared = true
  await goto('/core-configurations/' + shared.id + '?tab=assignments')
  await page.getByText('Xray · BlazeCore', { exact: true }).waitFor()
  await page.getByRole('link', { name: secondRow.display_name, exact: true }).waitFor()
  await page.getByText(dictionary.documentNodes.revision.replace('{{revision}}', '2'), { exact: false }).waitFor()
  const picker = page.getByRole('combobox', { name: dictionary.documentNodes.choose })
  assert.equal(await picker.locator('option').count(), 2)
  await picker.selectOption(instance)
  const review = page.getByRole('link', { name: dictionary.serverCore.review })
  await review.click()
  await page.locator('#server-config').getByText(shared.name, { exact: true }).waitFor()
  await page.getByRole('button', { name: dictionary.serverCore.apply, exact: true }).click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByText(new RegExp(shared.name)).waitFor()
  await dialog.getByRole('button', { name: dictionary.cancel, exact: true }).click()
  await goto(routeTo(instance) + '?config=' + shared.id + '&revision=2')
  await page.getByText(dictionary.serverCore.changed, { exact: true }).waitFor()
  assert.ok(await page.getByRole('button', { name: dictionary.serverCore.apply, exact: true }).isDisabled())
}

async function confirmEnable(page) {
  const enable = { name: dictionary.runtime.enable, exact: true }
  await page.getByRole('button', enable).click()
  const dialog = page.getByRole('alertdialog')
  const sent = page.waitForRequest(request => request.method() === 'POST')
  await dialog.getByRole('button', enable).click()
  await sent
}

async function enableWithNewRevision({ page, state, goto }) {
  state.shared = true
  state.assignment = { runtime_status: 'disabled', config_id: shared.id, name: shared.name, profile_revision: 2 }
  await goto(routeTo(instance))
  await page.locator('#server-config').getByText(shared.name).waitFor()
  await confirmEnable(page)
  await page.getByText(dictionary.coreChange.rollbackUnavailable).waitFor()
  assert.deepEqual(state.writes, ['POST ' + detail(instance) + '/runtime/switch'])
  assert.deepEqual(state.switchRequest.target, { engine: 'xray', expected_generation: 3 })
  assert.deepEqual(state.switchRequest.config, { id: shared.id, revision: shared.revision })
  assert.equal(state.switchRequest.source.profile_revision, 2)
}

async function enableEmpty({ page, state, goto }) {
  state.assignment = { runtime_status: 'disabled' }
  await goto(routeTo(instance))
  await confirmEnable(page)
  await page.getByText(dictionary.serverCore.changed, { exact: true }).waitFor()
  assert.deepEqual(state.writes, ['POST ' + detail(instance) + '/runtime/enable'])
  assert.deepEqual(state.enableRequest, { engine: 'xray', expected_generation: 3 })
}

async function enableUnchanged({ page, state, goto }) {
  state.shared = true
  state.assignment = { runtime_status: 'disabled', config_id: shared.id, name: shared.name, profile_revision: shared.revision }
  await goto(routeTo(instance))
  await page.locator('#server-config').getByText(shared.name).waitFor()
  await confirmEnable(page)
  await page.getByText(dictionary.serverCore.changed, { exact: true }).waitFor()
  assert.deepEqual(state.writes, ['POST ' + detail(instance) + '/runtime/enable'])
}

async function recoverDetachedCoreAfterLostReply({ page, state, goto }) {
  state.shared = true
  state.lostReply = true
  state.assignment = { runtime_status: 'disabled', config_id: shared.id, name: shared.name,
    profile_revision: shared.revision, reinstall_required: true }
  await goto(routeTo(instance))
  await page.locator('#server-config').getByText(shared.name).waitFor()
  await confirmEnable(page)
  await page.getByText(dictionary.coreChange.restored).waitFor()
  assert.deepEqual(state.writes, ['POST ' + detail(instance) + '/runtime/switch'])
  assert.deepEqual(state.switchRequest.config, { id: shared.id, revision: shared.revision })
  assert.ok(state.switchRequest.request_id)
  assert.ok(state.reads.includes(detail(instance) + '/runtime/switch'))
}

async function selectAndConfirm(page, label) {
  await page.getByRole('button', { name: label, exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: dictionary.runtime.install, exact: true }).click()
  await page.getByText(dictionary.coreChange.rollbackUnavailable).waitFor()
}

const release = { id: 'gh:9', provider: 'xtls_oci_v1', version: '26.11.10', tag: 'v26.11.10',
  channel: 'stable', status: 'preparable', published_at: stamp, source_sha: 'f'.repeat(40) }
const stableCatalogue = { ...catalogue, channels: { ...catalogue.channels, stable: 'listed' }, releases: [release] }
const upgradeBase = detail(instance) + '/xray/release-install'
const operation = '9254bb25-6769-49d2-b8cf-a7732bc9ac04'
const confirmUrl = upgradeBase + '/' + operation + '/confirm'

async function replyToUpgrade(route, state, path) {
  state.upgrade.push(route.request().postDataJSON())
  if (state.stale) return route.fulfill({ status: 409, json: { detail: { code: 'catalog_changed' } } })
  if (path === upgradeBase) {
    state.receipt = { node_uuid: instance, operation_id: operation, release_id: release.id, version: release.version,
      phase: 'prepared', base_generation: 3, expires_at: new Date(Date.now() + 90000).toISOString(),
      fingerprint: 'b'.repeat(64), activation_ready: true, result_generation: null, result_version: null }
    return route.fulfill({ status: 202, json: { ...state.receipt, phase: 'preparing', fingerprint: 'a'.repeat(64), activation_ready: false } })
  }
  if (path !== confirmUrl || !state.receipt) return route.abort()
  const confirmation = { ...state.receipt, phase: 'confirming', activation_ready: false }
  state.receipt = { ...confirmation, phase: 'running', result_generation: 4, active_generation: 4,
    result_version: release.version, active_version: release.version }
  state.assignment = { ...state.assignment, generation: 4, applied_generation: 4, core_version: release.version }
  return route.fulfill({ status: 202, json: confirmation })
}

async function upgradeRunningXray({ page, state, goto }) {
  state.assignment ??= { config_id: '13', name: 'Previous profile' }
  state.upgrade = []
  state.catalogue = stableCatalogue
  await goto(routeTo(instance))
  if (state.shared) await page.locator('#server-config').getByText(shared.name).waitFor()
  const install = { name: dictionary.runtime.install, exact: true }
  await page.getByRole('button', { name: dictionary.serverCore.changeVersion, exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', install).click()
  if (state.stale) {
    await page.getByText(dictionary.coreChange.releaseChanged).waitFor()
    assert.deepEqual(state.writes, ['POST ' + upgradeBase])
  } else {
    await page.locator('header').getByText(release.version, { exact: true }).waitFor()
    await page.locator('#server-config').getByText(state.assignment.name).waitFor()
    assert.deepEqual(state.writes, ['POST ' + upgradeBase, 'POST ' + confirmUrl])
    assert.deepEqual(state.upgrade[1], { expected_fingerprint: 'b'.repeat(64), confirm_disruption: true })
  }
  assert.deepEqual(state.upgrade[0], { release_id: release.id, catalog_revision: catalogue.catalog_revision, expected_generation: 3 })
}

async function upgradeWithUnchangedRevision(fixture) {
  fixture.state.shared = true
  fixture.state.assignment = { config_id: shared.id, name: shared.name, profile_revision: shared.revision }
  await upgradeRunningXray(fixture)
}

async function upgradeWithNewProfile({ page, state, goto }) {
  state.shared = true
  state.assignment ??= { config_id: '13', name: 'Previous profile', profile_revision: null }
  state.catalogue = stableCatalogue
  await goto(routeTo(instance))
  const picker = page.locator('#server-config')
  if (state.assignment.config_id !== shared.id) await chooseSharedSelect(page, picker, shared.name)
  await picker.getByText(shared.name).waitFor()
  await selectAndConfirm(page, dictionary.serverCore.changeVersion)
  assert.deepEqual(state.writes, ['POST ' + detail(instance) + '/runtime/switch'])
  assert.ok(!state.reads.includes(upgradeBase))
  assert.equal(state.switchRequest.source.status, 'running')
  assert.equal(state.switchRequest.source.config_id, state.assignment.config_id)
  assert.equal(state.switchRequest.source.profile_revision, state.assignment.profile_revision)
  assert.deepEqual(state.switchRequest.target, { engine: 'xray', expected_generation: 3,
    catalog_revision: catalogue.catalog_revision, release_id: release.id })
  assert.deepEqual(state.switchRequest.config, { id: shared.id, revision: shared.revision })
}

async function upgradeWithNewRevision(fixture) {
  fixture.state.assignment = { config_id: shared.id, name: shared.name, profile_revision: shared.revision - 1 }
  await upgradeWithNewProfile(fixture)
}

async function staleXrayUpgrade(fixture) {
  fixture.state.stale = true
  await upgradeRunningXray(fixture)
}

async function chooseDisabledVersion({ page, state, goto }) {
  state.assignment = { runtime_status: 'disabled' }
  state.catalogue = stableCatalogue
  await goto(routeTo(instance))
  await page.locator('#server-version').click()
  await page.getByRole('option', { name: release.tag }).click()
  await selectAndConfirm(page, dictionary.serverCore.changeVersion)
  assert.deepEqual(state.writes, ['POST ' + detail(instance) + '/runtime/switch'])
  assert.deepEqual(state.switchRequest.target, { engine: 'xray', expected_generation: 3,
    catalog_revision: catalogue.catalog_revision, release_id: release.id })
}

async function switchToBlazeNightly({ page, state, goto }) {
  state.assignment = { runtime_status: 'running' }
  const digest = 'sha256:' + 'd'.repeat(64)
  const release = { id: 'gh:8', version: '0.38', tag: 'v0.38', image: 'ghcr.io/kobaproduction/blazecore@' + digest,
    channel: 'nightly', status: 'needs_stop', published_at: stamp, source_sha: 'f'.repeat(40) }
  state.blaze = { ...catalogue, releases: [release], historical: [] }
  await goto(routeTo(instance))
  await inventory(page).click()
  await page.getByRole('option', { name: 'BlazeCore', exact: true }).click()
  await page.locator('#server-channel').getByText(dictionary.nodeCoreVersions.channels.prerelease).waitFor()
  await page.locator('#server-version').getByText(release.tag).waitFor()
  const channels = await openSharedSelect(page, page.locator('#server-channel'))
  assert.equal(await channels.getByRole('option', { name: 'Nightly', exact: true }).count(), 0)
  await closeSharedSelect(page, channels)
  assert.doesNotMatch(await page.locator('body').innerText(), /sha256:|[0-9a-f]{64}/)
  await selectAndConfirm(page, dictionary.serverCore.switch)
  assert.deepEqual(state.writes, ['POST ' + detail(instance) + '/runtime/switch'])
  assert.deepEqual(state.switchRequest.target, { engine: 'blazecore', expected_generation: 0,
    release: { id: release.id, catalog_revision: catalogue.catalog_revision, expected_digest: digest } })
}

async function legacyBookmarksDoNotResumeArchiveOrSubscriptionSync({ page, state, goto }) {
  state.assignment = { engine: 'blazecore', core_version: '0.38' }
  state.blaze = { ...catalogue, historical: [] }
  await goto(routeTo(instance) + '?tab=blazecore')
  await page.locator('header').getByText('0.38', { exact: true }).waitFor()
  await inventory(page).getByText('BlazeCore').waitFor()
  await goto(routeTo(instance) + '?tab=operations')
  await inventory(page).waitFor()
  assert.equal(await page.getByText(dictionary.nodes.subscriptionSync.action).count(), 0)
  assert.equal(state.reads.some(path => /replacement|subscription-sync|managed-inbounds/.test(path)), false)
  assert.deepEqual(state.writes, [])
}

async function enableWithNewProfile({ page, state, goto }) {
  state.shared = true
  state.assignment = { runtime_status: 'disabled', config_id: '13', name: 'Previous profile', profile_revision: null }
  await goto(routeTo(instance))
  await chooseSharedSelect(page, page.locator('#server-config'), shared.name)
  const enable = { name: dictionary.runtime.enable, exact: true }
  await page.getByRole('button', enable).click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByText(new RegExp(shared.name)).waitFor()
  await dialog.getByRole('button', enable).click()
  await page.getByText(dictionary.coreChange.rollbackUnavailable).waitFor()
  assert.deepEqual(state.writes, ['POST ' + detail(instance) + '/runtime/switch'])
  assert.deepEqual(state.switchRequest.target, { engine: 'xray', expected_generation: 3 })
  assert.deepEqual(state.switchRequest.config, { id: shared.id, revision: shared.revision })
  assert.equal(state.switchRequest.source.config_id, '13')
  assert.equal(state.switchRequest.source.status, 'disabled')
}

const cases = [
  [enableWithNewProfile, owner],
  [enableWithNewRevision, owner],
  [enableEmpty, owner],
  [enableUnchanged, owner],
  [recoverDetachedCoreAfterLostReply, owner],
  [chooseDisabledVersion, owner],
  [switchToBlazeNightly, owner],
  [upgradeRunningXray, owner],
  [upgradeWithUnchangedRevision, owner],
  [upgradeWithNewProfile, owner],
  [upgradeWithNewRevision, owner],
  [staleXrayUpgrade, owner],
  [legacyBookmarksDoNotResumeArchiveOrSubscriptionSync, owner],
  [sharedEditorReview, owner],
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
  const requested = process.argv.slice(2)
  for (const name of requested) assert.ok(cases.some(([run]) => run.name === name), 'Unknown browser case ' + name)
  for (const [run, actor] of cases) {
    if (requested.length && !requested.includes(run.name)) continue
    const f = await fixture(browser, origin, actor)
    try {
      await run(f)
      assert.deepEqual(f.state.forbidden, [], 'No legacy or retired per-node control reads, live records, or external traffic.')
      assert.deepEqual(f.state.unexpected, [], 'No extra Node control requests.')
      if (!f.state.assignment) assert.deepEqual(f.state.writes, [], 'No writes were attempted.')
      assert.deepEqual(f.state.pageErrors, [])
      console.log('PASS', run.name)
    } finally { await f.page.close() }
  }
} finally {
  await browser?.close()
  await server.close()
}

// Run from services/frontend after the coordinated production build:
// WAYLANE_VISUAL_BUILD=build node tests/blaze-official-release-selection.mjs
// This fixture can also be run from its staging path. All requests use synthetic same-origin routes.
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const fromFrontend = relative => resolve(process.cwd(), relative)
const loadLocal = createRequire(fromFrontend('package.json'))
const { chromium } = loadLocal('playwright')
const { openFixtureServer } = await import(pathToFileURL(fromFrontend('tests/fsd-visual-parity.mjs')))
const build = process.env.WAYLANE_VISUAL_BUILD
assert.ok(build, 'Set WAYLANE_VISUAL_BUILD to the accepted production build, not a dev server.')
await access(resolve(build, 'index.html'))

const { nodes: { blazecore: labels } } = JSON.parse(await readFile(fromFrontend('public/statics/locales/en.json'), 'utf8'))
const target = 'f1111111-1111-4111-8111-111111111111'
const oldNode = 'f2222222-2222-4222-8222-222222222222'
const name = 'Synthetic release target'
const time = '2026-12-18T18:00:00Z'
const prefix = 'ghcr.io/kobaproduction/blazecore@'
const stableDigest = 'sha256:' + 'a'.repeat(64)
const stableImage = prefix + stableDigest
const legacyImage = 'ghcr.io/arthurkoba/blazecore@sha256:' + 'b'.repeat(64)
const root = '/api/node-registry/nodes'
const base = node => root + '/' + node + '/blazecore'
const catalogPath = node => base(node) + '/releases'
const draftId = 'c3333333-3333-4333-8333-333333333333'
const snapshot = 'fixture-catalog-revision-1'
const fixtureOwner = {
  id: 21, username: 'Synthetic owner', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} },
}
const profile = {
  configured: true, generation: 11, revision: 3, applied_revision: 3, status: 'applied', reported_at: time,
  host: 'synthetic.invalid', ports: { vless: 24443 }, preset_id: null, source_config_id: draftId, source_config_revision: 3,
}
const group = { group_id: 41, generation: 11, experimental: true, billing: false }
const commonCaps = ['blazecore.json.v1', 'blazecore.private-socks.v1', 'blazecore.management.v1', 'blazecore.access.v1', 'blazecore.profile.v1']
function nodeRow(node_uuid, display_name, capabilities) {
  return { node_uuid, display_name, capabilities, status: 'approved', connection_mode: 'discovery',
    node_version: 'fixture', last_seen_at: time, machine_metrics: null, node_image: null }
}
const nodes = [
  nodeRow(target, name, [...commonCaps, 'blazecore.release-selection.v1', 'blazecore.official-image.v1']),
  nodeRow(oldNode, 'Synthetic historical target', commonCaps),
]
const stable = {
  id: 'gh:4101', channel: 'stable', tag: 'v0.34', version: '0.34', source_sha: 'd'.repeat(40),
  published_at: time, image: stableImage, status: 'selectable', reason: null,
}
const prerequisite = { ...stable, id: 'gh:4102', channel: 'prerelease', tag: 'v0.35', version: '0.35',
  status: 'unverified', reason: 'release_unverified', image: null }
const privateOci = { ...stable, id: 'gh:4103', tag: 'v0.36', version: '0.36',
  status: 'registry_unavailable', reason: 'registry_auth_required', image: null }
const historical = [{ id: 'legacy-fixture', image: legacyImage, label: 'Historical v0.31' }]
const stopped = { configured: true, generation: 7, applied_generation: 7, action: 'stop', image: null, status: 'stopped', reported_at: time }
const legacy = { configured: true, generation: 11, applied_generation: 11, action: 'deploy', image: legacyImage, status: 'running', reported_at: time }
const queued = { configured: true, generation: 8, applied_generation: 7, action: 'deploy', image: stableImage, status: 'pending', reported_at: null }
const expectedCommand = { action: 'deploy', expected_generation: 7,
  release: { id: stable.id, catalog_revision: snapshot, expected_digest: stableDigest } }

function initialState() {
  return { life: stopped, catalog: snapshot, result: 'queued', calls: [], unexpected: [], errors: [], reads: [], external: [] }
}

function mockCatalog(node, state) {
  const availability = node === oldNode ? 'incompatible_node' : state.life.status === 'stopped' ? 'selectable' : 'needs_stop'
  return { catalog_revision: state.catalog, observed_at: time, status: 'partial',
    releases: [{ ...stable, status: availability }, prerequisite, privateOci], historical }
}

function recordWrite(route, pathname, state) {
  const request = route.request()
  if (pathname !== base(target) || request.method() !== 'PUT') {
    state.unexpected.push([request.method(), pathname])
    return route.abort()
  }
  const input = request.postDataJSON()
  state.calls.push(input)
  if (input?.action !== 'deploy') {
    state.unexpected.push(['unexpected-operation', input?.action])
    return route.abort()
  }
  if (state.result === 'stale') {
    state.catalog = 'fixture-catalog-revision-2'
    return route.fulfill({ status: 409, json: { detail: 'Fixture catalog fence mismatch' } })
  }
  state.life = queued
  return route.fulfill({ json: { action: 'deploy', status: 'pending', generation: state.result === 'wrong-receipt' ? 77 : 8 } })
}

function readAnswer(path, state) {
  if (path === '/api/admin') return fixtureOwner
  if (path === root) return { nodes }
  if (path === base(target)) return state.life
  if (path === base(oldNode)) return legacy
  if ([catalogPath(target), catalogPath(oldNode)].includes(path)) return mockCatalog(path === catalogPath(target) ? target : oldNode, state)
  if ([target, oldNode].some(node => path === base(node) + '/replacement')) return null
  if ([target, oldNode].some(node => path === base(node) + '/replacement/releases')) {
    return { catalog_revision: 'f'.repeat(64), observed_at: time, status: 'ready', releases: [] }
  }
  if (path === base(oldNode) + '/profile') return profile
  if (path === base(oldNode) + '/access') return group
  if (path === base(target) + '/profile') return { configured: false, generation: 8, revision: 0, applied_revision: 0, ports: {} }
  if (path === base(target) + '/access') return { ...group, group_id: null, generation: 8 }
  if (path === '/api/core-configurations/blazecore') return { items: [{ id: draftId, name: 'Synthetic saved profile', revision: 3 }] }
  if (path === '/api/groups') return { groups: [{ id: 41, name: 'Synthetic dedicated group', is_disabled: false }], total: 1 }
  if (path === '/api/tls-presets') return []
  if (path === '/api/node-registry/analytics/summary') return { nodes: [] }
  return {}
}

async function fixture(browser, origin) {
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  const state = initialState()
  page.setDefaultTimeout(20000)
  await page.addInitScript(() => {
    localStorage.setItem('token', 'synthetic-only-blaze-release-fixture')
    localStorage.setItem('i18nextLng', 'en')
  })
  await page.routeWebSocket('**/*', socket => socket.close())
  page.on('pageerror', error => state.errors.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    const { origin: destination, pathname } = new URL(request.url())
    if (origin !== destination) {
      // The app shell's independent WayLane version badge is not the BlazeCore catalog.
      if (destination === 'https://api.github.com' && pathname.toLowerCase() === '/repos/kobaproduction/waylane/releases'
          && request.method() === 'GET') {
        return route.fulfill({ json: [], headers: { 'Access-Control-Allow-Origin': origin } })
      }
      state.external.push(destination)
      return route.abort()
    }
    if (pathname.startsWith('/sub/') || pathname.startsWith('/api/subscriptions')) {
      state.unexpected.push([request.method(), pathname])
      return route.abort()
    }
    if (!pathname.startsWith('/api/')) return route.continue()
    if (request.method() !== 'GET' && request.method() !== 'HEAD') return recordWrite(route, pathname, state)
    state.reads.push(pathname)
    return route.fulfill({ json: readAnswer(pathname, state) })
  })
  return { page, state, goto: (node = target) => page.goto(origin + '/#/nodes/registry/' + node + '?tab=blazecore') }
}

const section = page => page.getByRole('region', { name: labels.releaseCatalogTitle, exact: true })
const choices = page => section(page).getByRole('combobox', { name: labels.releaseCatalogTitle, exact: true })
const start = page => section(page).getByRole('button', { name: labels.deploy, exact: true })
const refresh = page => section(page).getByRole('button', { name: labels.releaseCatalogRefresh, exact: true })
const notice = (page, message) => section(page).getByText(message, { exact: false })

async function review({ page }) {
  const combo = choices(page)
  await combo.waitFor()
  await combo.selectOption(stable.id)
  await start(page).click()
  const dialog = page.getByRole('alertdialog', { name: labels.deploy, exact: true })
  await dialog.getByText(labels.releaseCatalogConfirmation.replace('{{version}}', stable.tag)
    .replace('{{node}}', name).replace('{{generation}}', '7'), { exact: true }).waitFor()
  return dialog
}

async function confirm(dialog) {
  await dialog.getByRole('button', { name: labels.confirm, exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function runningReceipt(f) {
  const { page, state, goto } = f
  await goto()
  const combo = choices(page)
  await combo.locator('option[value="' + stable.id + '"]').waitFor({ state: 'attached' })
  for (const disabled of [prerequisite, privateOci]) {
    assert.equal(await combo.locator('option[value="' + disabled.id + '"]').isDisabled(), true)
  }
  await notice(page, labels.releaseCatalogRegistryUnavailable).waitFor()
  assert.equal(await combo.locator('option[value="' + prerequisite.id + '"]').evaluate(option => option.parentElement.label),
    labels.releaseCatalogPrerelease)
  assert.equal(await combo.locator('option[value="' + stable.id + '"]').evaluate(option => option.parentElement.label),
    labels.releaseCatalogStable)
  await confirm(await review(f))
  await notice(page, labels.releaseCatalogPending).waitFor()
  assert.equal(await notice(page, labels.releaseCatalogActive).count(), 0)
  assert.deepEqual(state.calls, [expectedCommand])

  state.life = { ...queued, status: 'running', reported_at: time, reported_version: '0.34' }
  await refresh(page).click()
  await notice(page, labels.releaseCatalogPending).waitFor({ state: 'hidden' })
  assert.equal(await notice(page, labels.releaseCatalogActive).count(), 0)

  state.life = { ...state.life, applied_generation: 8 }
  await refresh(page).click()
  const active = notice(page, labels.releaseCatalogActive)
  await active.waitFor()
  const detail = await active.textContent()
  assert.ok(detail.includes('0.34') && detail.includes(labels.releaseCatalogGeneration.replace('{{generation}}', '8')))
  assert.deepEqual(state.calls, [expectedCommand], 'reading a receipt must not repeat deployment')
}

async function staleSelection(f) {
  const { page, state, goto } = f
  state.result = 'stale'
  await goto()
  const canceled = await review(f)
  await canceled.getByRole('button', { name: labels.cancel, exact: true }).click()
  await canceled.waitFor({ state: 'hidden' })
  assert.deepEqual(state.calls, [])
  await confirm(await review(f))
  await notice(page, labels.releaseCatalogStale).waitFor()
  assert.deepEqual(state.calls, [expectedCommand])
  assert.equal(await notice(page, labels.releaseCatalogPending).count(), 0)
  assert.equal(await notice(page, labels.releaseCatalogActive).count(), 0)
}

async function wrongQueueReceipt(f) {
  const { page, state, goto } = f
  state.result = 'wrong-receipt'
  await goto()
  await confirm(await review(f))
  await notice(page, labels.operationUnknown).waitFor()
  assert.equal(await notice(page, labels.releaseCatalogActive).count(), 0)
  assert.deepEqual(state.calls, [expectedCommand])
}

async function legacyIsReadOnly(f) {
  const { page, state, goto } = f
  await goto(oldNode)
  const combo = choices(page)
  await combo.locator('option[value="' + stable.id + '"]').waitFor({ state: 'attached' })
  assert.equal(await combo.locator('option[value="' + stable.id + '"]').isDisabled(), true)
  assert.equal(await start(page).isDisabled(), true)
  const host = page.getByRole('textbox', { name: labels.hostname, exact: true })
  const groupSelector = page.getByRole('combobox', { name: labels.group, exact: true })
  await host.waitFor()
  await groupSelector.waitFor()
  assert.equal(await host.inputValue(), profile.host)
  assert.equal(await groupSelector.inputValue(), String(group.group_id))
  await notice(page, labels.releaseCatalogHistorical).click()
  await section(page).getByText(legacyImage, { exact: true }).waitFor()
  const stop = page.getByRole('region', { name: labels.stop, exact: true }).getByRole('button', { name: labels.stop, exact: true })
  await stop.waitFor()
  assert.equal(await section(page).getByRole('button', { name: labels.stop, exact: true }).count(), 0)
  assert.ok(state.reads.includes(base(oldNode) + '/profile') && state.reads.includes(base(oldNode) + '/access'))
  assert.deepEqual(state.calls, [], 'browsing releases does not stop or change an older core')
}

async function launch() {
  const executablePath = process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined
  try {
    return await chromium.launch({ executablePath })
  } catch (error) {
    if (executablePath || process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  }
}

const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null }, logLevel: 'error',
})
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await launch()
  const scenarios = [
    ['catalog channels, private OCI denial, queued/mismatched report, then matched running', runningReceipt],
    ['no write on cancel; stale selection rejected with no replay', staleSelection],
    ['mismatched queue acknowledgement is unknown, not installed', wrongQueueReceipt],
    ['older running core and existing profile/group inspected without Stop or writes', legacyIsReadOnly],
  ]
  for (const [label, check] of scenarios) {
    const f = await fixture(browser, origin)
    try {
      await check(f)
      assert.deepEqual(f.state.unexpected, [])
      assert.deepEqual(f.state.errors, [])
      assert.ok(f.state.external.every(request => request === 'null'), 'no outbound registry/network calls')
      console.log('PASS ' + label)
    } finally { await f.page.close() }
  }
} finally {
  await browser?.close()
  await server.close()
}

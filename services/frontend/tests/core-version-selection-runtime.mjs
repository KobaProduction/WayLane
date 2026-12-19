// Run from services/frontend against the exact, already-built production artifact.
// WAYLANE_VISUAL_BUILD=build node tests/core-version-selection-runtime.mjs
// For system Chromium, set WAYLANE_QA_CHROMIUM_BINARY=/usr/bin/chromium.
// All HTTP responses are synthetic. No DEV, existing subscriptions, registry, or control socket.
import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { openFixtureServer } from './fsd-visual-parity.mjs'
import { chooseSharedSelect, closeSharedSelect, openSharedSelect } from './shared-core-select-fixture.mjs'

const build = process.env.WAYLANE_VISUAL_BUILD
assert.ok(build, 'Set WAYLANE_VISUAL_BUILD to the exact production bundle, not a dev server.')
await access(resolve(build, 'index.html'))

const node = 'f317f541-1df4-4b1f-b2ba-aeadae3a79be'
const otherNode = 'f317f542-1df4-4b1f-b2ba-aeadae3a79be'
const syntheticEpoch = '8e3ed47d-5659-4882-a58e-eb04638ef110'
const assignedBlazeProfile = '37710f6c-68a5-4b2c-9ae8-f5f7e5bd55b9'
const xrayOp = '9254bb25-6769-49d2-b8cf-a7732bc9ac04'
const priorXrayOp = '9254bb25-6769-49d2-b8cf-a7732bc9ac03'
const blazeOp = '9254bb25-6769-49d2-b8cf-a7732bc9ac05'
const now = new Date().toISOString()
const expiry = new Date(Date.now() + 15 * 60 * 1000).toISOString()
const tree = '/api/node-registry/nodes'
const base = tree + '/' + node
const corePath = engine => base + '/' + engine
const opPath = engine => corePath(engine) + (engine === 'xray' ? '/release-install' : '/replacement')
const confirmPath = (engine, id) => opPath(engine) + '/' + id + '/confirm'
const blazePin = 'sha256:' + '9'.repeat(64)
const qualified = provider => ({
  provider, channel: 'stable', source_sha: 'e'.repeat(40), published_at: now, status: 'preparable', reason: null,
})
const xray = { ...qualified('xtls_oci_v1'), id: 'gh:6101', tag: 'v26.12.3', version: '26.12.3' }
const blaze = { ...qualified('github_linux_amd64_archive_v1'), id: 'gh:6201', tag: 'v0.94', version: '0.94',
  archive_digest: blazePin }
const earlier = { xray: '26.10.21', blazecore: '0.91' }
const current = { xray, blazecore: blaze }
const ids = { xray: xrayOp, blazecore: blazeOp }
const revisions = { xray: 'f'.repeat(64), blazecore: 'e'.repeat(64) }
const generation = { xray: 17, blazecore: 11 }
const identity = fingerprint => fingerprint.repeat(64)
const declaredArchiveImage = 'ghcr.io/kobaproduction/blazecore@sha256:' + '4'.repeat(64)
const stableLauncher = 'gcr.io/distroless/cc-debian13@sha256:c1d567fe26771fdc8e105374fd74518b8c0b0835854e50002155f8bf0c5b3136'
const requiredCaps = ['xray.protobuf.binary', 'xray.official-release-install.v1',
  'blazecore.json.v1', 'blazecore.native-config', 'blazecore.private-socks.v1', 'blazecore.management.v1',
  'blazecore.access.v1', 'blazecore.profile.v1', 'blazecore.release-selection.v1', 'blazecore.official-image.v1',
  'blazecore.official-archive.v1', 'blazecore.replacement.v1', 'blazecore.replacement-activation.v1']
const owner = { id: 21, username: 'Synthetic operator', status: 'active',
  role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
const observer = { ...owner, role: { id: 2, name: 'Read only', is_owner: false,
  permissions: { nodes: { read: true, update_core: false }, cores: { read: true } } } }
const priorProfile = { configured: true, status: 'applied', generation: 11, revision: 3, applied_revision: 3,
  host: 'synthetic.invalid', ports: { vless: 24443 }, preset_id: null, reported_at: now,
  source_config_id: assignedBlazeProfile, source_config_revision: 8 }

function registration() {
  return { node_uuid: node, display_name: 'Synthetic dual-core Node', capabilities: requiredCaps, status: 'approved',
    connection_mode: 'discovery', node_version: 'fixture', last_seen_at: now, node_image: null, machine_metrics: null }
}

function installedXray(version = earlier.xray, generation = 17) {
  return { configured: true, runtime_status: 'running', image_version: version, generation,
    applied_generation: generation, source_core_id: 73, action: 'update', reported_at: now }
}

function installedBlaze() {
  return { configured: true, image: declaredArchiveImage, status: 'running', action: 'deploy',
    generation: 11, applied_generation: 11, reported_at: now, reported_version: earlier.blazecore }
}

function operation(engine, phase = 'preparing', extra = {}) {
  const descriptor = current[engine]
  const common = { operation_id: ids[engine], node_uuid: node, phase, activation_ready: phase === 'prepared',
    fingerprint: identity(phase === 'preparing' ? '1' : '2'), release_id: descriptor.id, version: descriptor.version,
    base_generation: generation[engine], expires_at: expiry, reason: null, result_generation: null }
  return engine === 'xray' ? { ...common, result_version: null, active_generation: null, active_version: null, ...extra } : { ...common,
    base_profile_revision: 3, archive_digest: blazePin, result_profile_revision: null, result_epoch: null, ...extra }
}

function initialState() {
  return { actor: owner, reads: [], writes: [], outside: [], errors: [], stale: false,
    life: { xray: installedXray(), blazecore: installedBlaze() }, profile: priorProfile, groupGeneration: 11,
    operations: { xray: operation('xray', 'running', { operation_id: priorXrayOp, release_id: 'gh:6001',
      base_generation: 16, result_generation: 17, version: earlier.xray, result_version: earlier.xray,
      active_generation: 17, active_version: earlier.xray }), blazecore: null } }
}

function catalogue(engine) {
  const release = current[engine]
  const preview = { ...release, id: 'gh:6102', tag: 'v26.12.4', version: '26.12.4',
    channel: 'prerelease', status: 'unverified', reason: 'image_unverified' }
  const verifiedPreview = { ...preview, id: 'gh:6103', tag: 'v26.12.5', version: '26.12.5', status: 'preparable', reason: null }
  return { catalog_revision: revisions[engine], observed_at: now, status: engine === 'xray' ? 'partial' : 'ready',
    channels: { stable: 'listed', prerelease: engine === 'xray' ? 'listed' : 'not_published', nightly: 'not_published' },
    releases: engine === 'xray' ? [release, preview, verifiedPreview] : [release] }
}

function bodyFor(engine) {
  return { release_id: current[engine].id, catalog_revision: revisions[engine], expected_generation: generation[engine],
    ...(engine === 'blazecore' ? { expected_profile_revision: 3, expected_digest: blazePin } : {}) }
}

function readAnswer(url, state) {
  const { pathname, searchParams } = url
  if (pathname === '/api/admin') return state.actor
  if (pathname === tree) return { nodes: [registration()] }
  if (pathname === base) return registration()
  if (pathname === base + '/core-releases') {
    const engine = searchParams.get('engine')
    if (Object.hasOwn(current, engine)) return catalogue(engine)
    state.outside.push(['unrecognized catalog engine', engine])
    return {}
  }
  for (const engine of Object.keys(current)) {
    if (pathname === corePath(engine)) return state.life[engine]
    if (pathname === opPath(engine)) return state.operations[engine]
  }
  if (pathname === corePath('blazecore') + '/profile') return state.profile
  if (pathname === corePath('blazecore') + '/access') {
    return { group_id: 7, generation: state.groupGeneration, experimental: true, billing: false }
  }
  if (pathname === '/api/groups') return { groups: [{ id: 7, name: 'Synthetic preserved group' }], total: 1 }
  if (pathname === '/api/tls-presets') return []
  if (pathname === '/api/cores/simple') return { cores: [{ id: 73, name: 'Synthetic preserved profile', type: 'xray' }] }
  return {}
}

function writeAnswer(route, path, state) {
  const request = route.request()
  const engine = Object.keys(current).find(engine => [opPath(engine), confirmPath(engine, ids[engine])].includes(path))
  if (!engine || request.method() !== 'POST' || state.actor !== owner) {
    state.outside.push([request.method(), path])
    return route.abort()
  }
  state.writes.push({ path, input: request.postDataJSON() })
  if (state.stale) return route.fulfill({ status: 409, json: { detail: { code: 'catalog_changed' } } })
  state.operations[engine] = operation(engine, path === opPath(engine) ? 'preparing' : 'confirming')
  return route.fulfill({ status: 202, json: state.operations[engine] })
}

async function fixture(browser, origin) {
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  const state = initialState()
  page.setDefaultTimeout(20000)
  await page.addInitScript(() => {
    localStorage.setItem('token', 'synthetic-unified-core-versions-fixture')
    localStorage.setItem('i18nextLng', 'en')
  })
  await page.routeWebSocket('**/*', socket => socket.close())
  page.on('pageerror', error => state.errors.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      // Satisfy the independent app-shell update badge without making a network request.
      if (request.method() === 'GET' && url.origin === 'https://api.github.com'
        && url.pathname.toLowerCase() === '/repos/kobaproduction/waylane/releases') {
        return route.fulfill({ json: [], headers: { 'Access-Control-Allow-Origin': origin } })
      }
      if (url.origin !== 'null') state.outside.push(['outside', url.origin])
      return route.abort()
    }
    const path = url.pathname
    if (path.startsWith('/sub/') || path.startsWith('/api/subscriptions') || path.startsWith(tree + '/' + otherNode)) {
      state.outside.push([request.method(), path])
      return route.abort()
    }
    if (!path.startsWith('/api/')) return route.continue()
    if (!['GET', 'HEAD'].includes(request.method())) return writeAnswer(route, path, state)
    state.reads.push(path + url.search)
    return route.fulfill({ json: readAnswer(url, state) })
  })
  const goto = engine => page.goto(origin + '/#/nodes/registry/' + node + '?tab=core-versions&core=' + engine,
    { waitUntil: 'domcontentloaded' })
  return { page, state, goto }
}

const section = page => page.getByRole('region', { name: 'Core versions', exact: true })
const type = page => section(page).getByRole('combobox', { name: 'Core type', exact: true })
const choices = page => section(page).getByRole('combobox', { name: 'Official version', exact: true })
const channels = page => section(page).getByRole('combobox', { name: 'Release channel', exact: true })
const install = page => section(page).getByRole('button', { name: 'Install', exact: true })
const refresh = page => section(page).getByRole('button', { name: 'Refresh status', exact: true })
const running = page => section(page).getByRole('status', { name: 'Running version', exact: true })
const versionText = value => new RegExp('^v?' + value.replaceAll('.', '\\.') + '$')
const waitRead = (page, path) => page.waitForResponse(reply =>
  reply.request().method() === 'GET' && new URL(reply.url()).pathname === path)
const waitWrite = (page, path) => page.waitForResponse(reply =>
  reply.request().method() === 'POST' && new URL(reply.url()).pathname === path)

async function choose(page, engine) {
  await chooseSharedSelect(page, channels(page), 'Stable')
  await chooseSharedSelect(page, choices(page), current[engine].tag)
}
async function requestInstallation(f, engine) {
  const { page, state } = f
  await choose(page, engine)
  assert.deepEqual(state.writes, [], 'Selection, by itself, cannot write.')
  assert.equal(await install(page).count(), 1)
  await Promise.all([waitWrite(page, opPath(engine)), install(page).click()])
  assert.deepEqual(state.writes, [{ path: opPath(engine), input: bodyFor(engine) }])
  await running(page).waitFor()
  assert.equal(await running(page).getByText(versionText(current[engine].version)).count(), 0)
}
async function preparedConfirmation(f, engine) {
  const { page, state } = f
  const confirm = waitWrite(page, confirmPath(engine, ids[engine]))
  state.operations[engine] = operation(engine, 'prepared')
  assert.equal((await confirm).status(), 202)
  assert.deepEqual(state.writes, [
    { path: opPath(engine), input: bodyFor(engine) },
    { path: confirmPath(engine, ids[engine]), input: { expected_fingerprint: identity('2'), confirm_disruption: true } },
  ])
  assert.equal(await page.getByRole('alertdialog').count(), 0, 'One explicit Install is the visible action.')
}
async function reread(f, engine) {
  const [runtime, receipt] = await Promise.all([waitRead(f.page, corePath(engine)), waitRead(f.page, opPath(engine)), refresh(f.page).click()])
  await Promise.all([runtime.finished(), receipt.finished()])
}
async function provesRunning(f, engine, expected) {
  await running(f.page).getByText(versionText(expected)).waitFor()
  assert.equal(f.state.writes.length, 2, 'Read-back never repeats either mutation.')
}
async function observeXrayPoll(f, update) {
  // While the in-progress attempt does its own readback, Refresh is unavailable.
  const read = Promise.all([waitRead(f.page, corePath('xray')), waitRead(f.page, opPath('xray'))])
  update()
  const responses = await read
  await Promise.all(responses.map(response => response.finished()))
  await f.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function ordinaryXrayGenerationIsNotMeasured(f, receipt) {
  const { page, state } = f
  state.life.xray = { ...installedXray(xray.version, 19), reported_at: new Date().toISOString() }
  state.operations.xray = { ...receipt, active_generation: null, active_version: null }
  await reread(f, 'xray')
  await running(page).getByText('Not confirmed', { exact: true }).waitFor()
  const history = section(page).locator('p').filter({ hasText: /^Last confirmed version:/ })
  await history.getByText(versionText(xray.version)).waitFor()
  // Reload loses any component memory; the server's earlier measured receipt remains solely historical.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await history.getByText(versionText(xray.version)).waitFor()
  await running(page).getByText('Not confirmed', { exact: true }).waitFor()
  assert.equal(await running(page).getByText(versionText(xray.version)).count(), 0)
  assert.equal(state.writes.length, 2, 'A subsequent configuration report must not retry installation.')
}

async function xrayThroughUnifiedSelector(f) {
  const { page, state, goto } = f
  await goto('xray')
  await running(page).getByText(versionText(earlier.xray)).waitFor()
  await section(page).getByText('73', { exact: true }).waitFor()
  await section(page).getByText('No official Nightly is published for this core.', { exact: true }).waitFor()
  const published = await openSharedSelect(page, channels(page))
  assert.equal(await published.getByRole('option', { name: 'Nightly', exact: true }).count(), 0,
    'A published prerelease is not a distinct official Nightly.')
  await published.getByRole('option', { name: 'Prerelease', exact: true }).click()
  await published.waitFor({ state: 'hidden' })
  const previews = await openSharedSelect(page, choices(page))
  assert.ok(await previews.getByRole('option', { name: 'v26.12.4', exact: true }).isDisabled())
  assert.equal(await previews.getByRole('option', { name: xray.tag, exact: true }).count(), 0)
  await previews.getByRole('option', { name: 'v26.12.5', exact: true }).click()
  await previews.waitFor({ state: 'hidden' })
  await chooseSharedSelect(page, channels(page), 'Stable')
  assert.ok(await install(page).isDisabled(), 'A release is not carried across channels.')
  await chooseSharedSelect(page, type(page), 'BlazeCore')
  const blazeOptions = await openSharedSelect(page, choices(page))
  await blazeOptions.getByRole('option', { name: blaze.tag, exact: true }).waitFor()
  assert.equal(await blazeOptions.getByRole('option', { name: xray.tag, exact: true }).count(), 0)
  await closeSharedSelect(page, blazeOptions)
  assert.deepEqual(state.writes, [])
  await chooseSharedSelect(page, type(page), 'Xray')
  await requestInstallation(f, 'xray')
  await preparedConfirmation(f, 'xray')
  const reported = operation('xray', 'running', { result_generation: 18, result_version: xray.version,
    active_generation: 18, active_version: xray.version })
  await observeXrayPoll(f, () => {
    state.operations.xray = reported
    state.life.xray = { ...installedXray(xray.version, 18), applied_generation: 17 }
  })
  assert.equal(await running(page).getByText(versionText(xray.version)).count(), 0, 'Queued version is not measured at old generation.')
  await observeXrayPoll(f, () => {
    state.operations.xray = { ...reported, result_version: '26.12.9', active_generation: null, active_version: null }
    state.life.xray = installedXray(xray.version, 18)
  })
  await running(page).getByText('Not confirmed', { exact: true }).waitFor()
  assert.equal(await running(page).getByText(versionText(xray.version)).count(), 0, 'Desired version cannot replace wrong measured version.')
  state.operations.xray = reported
  await provesRunning(f, 'xray', xray.version)
  await ordinaryXrayGenerationIsNotMeasured(f, reported)
  assert.equal(state.life.xray.source_core_id, 73)
  assert.equal(state.life.blazecore.reported_version, earlier.blazecore)
}
async function blazeThroughUnifiedSelector(f) {
  const { state, goto } = f
  await goto('blazecore')
  await requestInstallation(f, 'blazecore')
  await preparedConfirmation(f, 'blazecore')
  state.operations.blazecore = operation('blazecore', 'reconciling', {
    result_generation: 12, result_profile_revision: 3, result_epoch: syntheticEpoch,
  })
  state.life.blazecore = { ...state.life.blazecore, generation: 12, applied_generation: 12, image: null,
    reported_version: blaze.version, execution_provider: blaze.provider, archive_digest: blazePin, launcher_image: stableLauncher }
  await reread(f, 'blazecore')
  assert.equal(await running(f.page).getByText(versionText(blaze.version)).count(), 0, 'A runtime response is not a settled replacement.')
  state.operations.blazecore = { ...state.operations.blazecore, phase: 'running' }
  state.profile = { ...priorProfile, generation: 12 }
  state.groupGeneration = 12
  await reread(f, 'blazecore')
  await provesRunning(f, 'blazecore', blaze.version)
  await section(f.page).getByText(assignedBlazeProfile, { exact: true }).waitFor()
  assert.equal(state.profile.revision, 3)
  assert.equal(state.profile.source_config_revision, 8)
  assert.equal(state.life.xray.generation, 17)
}
async function staleXraySelectionCannotConfirm(f) {
  f.state.stale = true
  await f.goto('xray')
  await requestInstallation(f, 'xray')
  await section(f.page).getByText('The selected version or the node state has changed. Refresh and choose again.',
    { exact: true }).waitFor()
  assert.deepEqual(f.state.writes, [{ path: opPath('xray'), input: bodyFor('xray') }])
  await running(f.page).getByText(versionText(earlier.xray)).waitFor()
}
async function readonlyOperator(f) {
  f.state.actor = observer
  await f.goto('xray')
  await section(f.page).waitFor()
  await running(f.page).getByText(versionText(earlier.xray)).waitFor()
  if (await install(f.page).count()) assert.ok(await install(f.page).isDisabled())
  assert.deepEqual(f.state.writes, [])
}

const server = await openFixtureServer({})
let browser
try {
  await server.listen()
  const port = server.httpServer.address().port
  const origin = 'http://127.0.0.1:' + port
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined })
  for (const check of [xrayThroughUnifiedSelector, blazeThroughUnifiedSelector, staleXraySelectionCannotConfirm, readonlyOperator]) {
    const f = await fixture(browser, origin)
    try {
      await check(f)
      assert.deepEqual(f.state.outside, [], 'No external, subscription, second Node, or unrelated writes.')
      assert.deepEqual(f.state.errors, [])
      console.log('PASS', check.name)
    } finally { await f.page.close() }
  }
} finally {
  await browser?.close()
  await server.close()
}

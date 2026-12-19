// Production bundle and loopback synthetic API only. No DEV, registry calls, subscriptions or actual node actions.
// Set WAYLANE_VISUAL_BUILD=build from services/frontend before an integrated browser run.
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'
import { chooseSharedSelect, closeSharedSelect, openSharedSelect } from './shared-core-select-fixture.mjs'

const build = process.env.WAYLANE_VISUAL_BUILD
assert.ok(build, 'Expected an exact production build, not a dev server.')
await access(resolve(build, 'index.html'))
const { nodeCoreVersions: labels, nodes: { blazecore: profileLabels } } = JSON.parse(await readFile('public/statics/locales/en.json', 'utf8'))
const uuid = '11111111-2222-4333-8444-555555555555'
const operationId = '99999999-2222-4333-8444-555555555555'
const nodeName = 'Synthetic archive pilot'
const nodeBase = '/api/node-registry/nodes/' + uuid
const base = nodeBase + '/blazecore'
const availableVersions = nodeBase + '/core-releases'
const replacement = base + '/replacement'
const scope = replacement + '/' + operationId + '/confirm'
const provider = 'github_linux_amd64_archive_v1'
const time = '2026-12-18T18:00:00Z'
const archiveDigest = 'sha256:' + 'a'.repeat(64)
const legacyImage = 'ghcr.io/arthurkoba/blazecore@sha256:' + 'b'.repeat(64)
const archive = {
  id: 'gh:4600', provider, channel: 'stable', tag: 'v0.91', version: '0.91', archive_digest: archiveDigest, source_sha: 'd'.repeat(40),
  published_at: time, status: 'preparable', reason: null,
}
const priorArchiveDigest = 'sha256:' + 'c'.repeat(64)
const priorArchive = { ...archive, id: 'gh:4500', tag: 'v0.90', version: '0.90', archive_digest: priorArchiveDigest }
const catalogue = { catalog_revision: '7'.repeat(64), observed_at: time, status: 'ready', releases: [archive, priorArchive],
  channels: { stable: 'listed', prerelease: 'not_published', nightly: 'not_published' } }
const prepareBody = {
  release_id: archive.id, catalog_revision: catalogue.catalog_revision, expected_generation: 11,
  expected_profile_revision: 3, expected_digest: archiveDigest,
}
const receipt = {
  operation_id: operationId, node_uuid: uuid, phase: 'preparing', fingerprint: '2'.repeat(64), activation_ready: false,
  release_id: archive.id, version: archive.version, archive_digest: archiveDigest, base_generation: 11, base_profile_revision: 3,
  expires_at: '2099-12-18T18:00:00Z', result_generation: null, result_profile_revision: null, result_epoch: null, reason: null,
}
const prepared = { ...receipt, phase: 'prepared', fingerprint: '3'.repeat(64), activation_ready: true }
const result = { ...prepared, result_generation: 12, result_profile_revision: 4, result_epoch: 'fixture-epoch-12' }
const capabilities = ['blazecore.json.v1', 'blazecore.native-config', 'blazecore.management.v1', 'blazecore.access.v1',
  'blazecore.profile.v1', 'blazecore.replacement.v1']
const legacy = { configured: true, image: legacyImage, reported_version: '0.89', status: 'running', action: 'deploy', generation: 11, applied_generation: 11, reported_at: time }
const actual = { ...legacy, image: null, archive_digest: archiveDigest, execution_provider: provider,
  reported_version: archive.version, generation: 12, applied_generation: 12 }
const priorRuntime = { ...actual, generation: 11, applied_generation: 11, archive_digest: priorArchiveDigest, reported_version: priorArchive.version }
const priorReceipt = { ...result, operation_id: '77777777-2222-4333-8444-555555555555', phase: 'running', version: priorArchive.version, release_id: priorArchive.id,
  archive_digest: priorArchiveDigest, base_generation: 10, result_generation: 11, result_profile_revision: 3, result_epoch: 'fixture-epoch-11' }
const legacyProfile = { configured: true, status: 'applied', generation: 11, revision: 3, applied_revision: 3,
  host: 'synthetic.invalid', ports: { vless: 24443 }, preset_id: null, reported_at: time }
const actor = { id: 21, username: 'Synthetic operator', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }

function initial() {
  return { capabilities, runtime: legacy, profile: legacyProfile, operation: null, writes: [], reads: [], outside: [], errors: [], stale: false, unknownConfirm: false }
}
function nodeRegistration(state) {
  return { node_uuid: uuid, display_name: nodeName, capabilities: state.capabilities, status: 'approved',
    connection_mode: 'discovery', node_version: 'fixture', last_seen_at: time, node_image: null, machine_metrics: null }
}

function reads(path, state, engine) {
  if (path === '/api/admin') return actor
  if (path === nodeBase) return nodeRegistration(state)
  if (path === base) return state.runtime
  if (path === base + '/profile') return state.profile
  if (path === base + '/access') return { group_id: 7, generation: state.runtime.generation, experimental: true, billing: false }
  if (path === base + '/releases') return { catalog_revision: 'oci-fixture', observed_at: time, status: 'ready', releases: [], historical: [] }
  if (path === availableVersions) return engine === 'blazecore' ? catalogue : { ...catalogue, releases: [], status: 'unavailable' }
  if (path === replacement) return state.operation
  if (path === '/api/groups') return { groups: [{ id: 7, name: 'Synthetic group retained', is_disabled: false }], total: 1 }
  if (path === '/api/tls-presets') return []
  if (path === '/api/core-configurations/blazecore') return { items: [] }
  return {}
}

function writes(route, path, state) {
  const request = route.request()
  if (request.method() !== 'POST' || ![replacement, scope].includes(path)) {
    state.outside.push([request.method(), path])
    return route.abort()
  }
  const input = request.postDataJSON()
  state.writes.push({ path, input })
  if (state.stale) return route.fulfill({ status: 409, json: { detail: 'Synthetic expired preview' } })
  if (state.unknownConfirm && path === scope) return route.fulfill({ status: 503, json: { detail: 'Synthetic reply unavailable' } })
  state.operation = path === replacement ? receipt : { ...prepared, phase: 'confirming' }
  return route.fulfill({ status: 202, json: state.operation })
}

async function fixture(browser, origin) {
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  const state = initial()
  await page.addInitScript(() => {
    localStorage.setItem('token', 'synthetic-only-archive-replacement-fixture')
    localStorage.setItem('i18nextLng', 'en')
  })
  page.on('pageerror', error => state.errors.push(error.message))
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.route('**/*', route => {
    const request = route.request()
    const { origin: destination, pathname, searchParams } = new URL(request.url())
    if (origin !== destination) {
      if (destination === 'https://api.github.com' && pathname.toLowerCase() === '/repos/kobaproduction/waylane/releases'
          && request.method() === 'GET') return route.fulfill({ json: [], headers: { 'Access-Control-Allow-Origin': origin } })
      if (destination !== 'null') state.outside.push(destination)
      return route.abort()
    }
    if (pathname.startsWith('/sub/') || pathname.startsWith('/api/subscriptions')) {
      state.outside.push(pathname)
      return route.abort()
    }
    if (!pathname.startsWith('/api/')) return route.continue()
    if (request.method() === 'GET' || request.method() === 'HEAD') {
      state.reads.push(pathname)
      return route.fulfill({ json: reads(pathname, state, searchParams.get('engine')) })
    }
    return writes(route, pathname, state)
  })
  const nodeRoute = origin + '/#/nodes/registry/' + uuid
  return { page, state,
    goto: () => page.goto(nodeRoute + '?tab=core-versions&core=blazecore', { waitUntil: 'domcontentloaded' }),
    gotoLegacy: () => page.goto(nodeRoute + '?tab=blazecore', { waitUntil: 'domcontentloaded' }) }
}

const section = page => page.getByRole('region', { name: labels.title, exact: true })
const version = page => section(page).getByRole('combobox', { name: labels.version, exact: true })
const engine = page => section(page).getByRole('combobox', { name: labels.engine, exact: true })
const channels = page => section(page).getByRole('combobox', { name: labels.channel, exact: true })
async function chooseRelease(page, release) {
  await chooseSharedSelect(page, channels(page), labels.channels[release.channel])
  await chooseSharedSelect(page, version(page), release.tag)
}
const button = (page, message) => section(page).getByRole('button', { name: message, exact: true })
const text = (page, message) => section(page).getByText(message)
const running = (page, value = labels.notConfirmed) => section(page)
  .getByRole('status', { name: labels.runningVersion, exact: true }).getByText(value, { exact: true })
const refresh = page => button(page, labels.refresh).click()
const readCount = (state, path) => state.reads.filter(value => value === path).length
const waitForRead = (page, path) => page.waitForResponse(response =>
  response.request().method() === 'GET' && new URL(response.url()).pathname === path)
const waitForWrite = (page, path) => page.waitForResponse(response =>
  response.request().method() === 'POST' && new URL(response.url()).pathname === path)

async function observePhase(page, phase) {
  return page.waitForResponse(async response => {
    if (response.request().method() !== 'GET' || new URL(response.url()).pathname !== replacement) return false
    return (await response.json())?.phase === phase
  })
}

async function install(page) {
  await chooseRelease(page, archive)
  await text(page, labels.disruption).waitFor()
  const posted = waitForWrite(page, replacement)
  await button(page, labels.install).click()
  await posted
  assert.equal(await page.getByRole('alertdialog').count(), 0, 'Install is the only intentional action')
}

async function exactReplacement({ page, state, goto, gotoLegacy }) {
  await goto()
  if (state.runtime.execution_provider === provider) {
    await running(page, priorArchive.version).waitFor()
    await chooseSharedSelect(page, channels(page), labels.channels.stable)
    const options = await openSharedSelect(page, version(page))
    const activeOption = options.getByRole('option', { name: priorArchive.tag, exact: true })
    assert.ok(await activeOption.isDisabled(), 'The current immutable artifact is not a replacement choice')
    await closeSharedSelect(page, options)
  }
  await install(page)
  await text(page, labels.outcomes.waiting).waitFor()
  assert.deepEqual(state.writes, [{ path: replacement, input: prepareBody }])
  assert.ok(await button(page, labels.install).isDisabled(), 'One approval cannot start a second request')
  const confirmed = waitForWrite(page, scope)
  state.operation = prepared
  await confirmed
  await text(page, labels.lastConfirmed).waitFor()
  assert.deepEqual(state.writes[1], { path: scope, input: { expected_fingerprint: prepared.fingerprint, confirm_disruption: true } })

  const catalogReads = readCount(state, availableVersions)
  const coreReads = readCount(state, base)
  const profileReads = readCount(state, base + '/profile')
  const foreign = { ...prepared, operation_id: '88888888-2222-4333-8444-555555555555' }
  const sawForeign = waitForRead(page, replacement)
  state.operation = foreign
  assert.equal((await (await sawForeign).json()).operation_id, foreign.operation_id)
  await text(page, labels.outcomes.waiting).waitFor()

  const reconciling = observePhase(page, 'reconciling')
  state.operation = { ...result, phase: 'reconciling' }
  state.runtime = actual
  await reconciling
  await running(page).waitFor()
  assert.equal(await running(page, archive.version).count(), 0)
  assert.equal(readCount(state, base), coreReads, 'nonterminal polling never re-reads lifecycle')
  assert.equal(readCount(state, availableVersions), catalogReads, 'polling never re-reads the version catalog')

  const once = Promise.all([waitForRead(page, base), waitForRead(page, base + '/profile')])
  state.operation = { ...result, phase: 'running' }
  await once
  await running(page).waitFor()
  const settledReads = readCount(state, replacement)
  await page.waitForTimeout(2250)
  assert.equal(readCount(state, replacement), settledReads, 'polling stops on terminal proof')
  assert.equal(readCount(state, base), coreReads + 1, 'one terminal lifecycle refresh')
  assert.equal(readCount(state, base + '/profile'), profileReads + 1, 'one terminal profile refresh')
  assert.equal(readCount(state, availableVersions), catalogReads)
  state.profile = { ...legacyProfile, generation: 12, revision: 4, applied_revision: 4 }
  await refresh(page)
  await running(page, archive.version).waitFor()

  // Starting a later preparation must not hide an already running archive, even after reloading the tab.
  state.operation = { ...receipt, version: '0.92', base_generation: 12, base_profile_revision: 4 }
  await page.reload({ waitUntil: 'domcontentloaded' })
  await text(page, labels.outcomes.waiting).waitFor()
  await running(page, archive.version).waitFor()
  assert.equal(state.writes.length, 2)

  await gotoLegacy()
  const host = page.getByRole('textbox', { name: profileLabels.hostname, exact: true })
  const group = page.getByRole('combobox', { name: profileLabels.group, exact: true })
  assert.equal(await host.inputValue(), legacyProfile.host)
  assert.equal(await group.inputValue(), '7')
  assert.equal(state.writes.length, 2, 'The separate edit view never resumes an install')
}

async function unavailableAndStale({ page, state, goto }) {
  state.capabilities = capabilities.filter(value => value !== 'blazecore.replacement.v1')
  await goto()
  await text(page, labels.unsupported).waitFor()
  assert.ok(await button(page, labels.install).isDisabled())
  assert.equal(state.writes.length, 0)
  state.capabilities = capabilities
  await page.reload({ waitUntil: 'domcontentloaded' })
  state.stale = true
  await install(page)
  await text(page, labels.outcomes.stale).waitFor()
  assert.equal(state.writes.length, 1)
  assert.ok(await button(page, labels.install).isDisabled())
}

async function repeatArchiveReplacement(fixture) {
  fixture.state.runtime = priorRuntime
  fixture.state.operation = priorReceipt
  await exactReplacement(fixture)
}

async function noResumeAfterReload({ page, state, goto }) {
  await goto()
  await install(page)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await text(page, labels.outcomes.waiting).waitFor()
  state.operation = prepared
  await text(page, labels.outcomes.failed).waitFor()
  assert.ok(await button(page, labels.install).isDisabled())
  assert.equal(state.writes.length, 1, 'A prepared receipt after reload is observation only')
}

async function navigateWithoutConfirm({ page, state, goto }) {
  await goto()
  await install(page)
  await text(page, labels.outcomes.waiting).waitFor()
  await chooseSharedSelect(page, engine(page), 'Xray')
  await text(page, labels.unavailable).waitFor()
  state.operation = prepared
  await chooseSharedSelect(page, engine(page), 'BlazeCore')
  await chooseRelease(page, priorArchive)
  await text(page, labels.outcomes.failed).waitFor()
  assert.ok(await button(page, labels.install).isDisabled())
  assert.equal(state.writes.length, 1, 'Changing core type disarms the old intent')
}

async function staleBaseline({ page, state, goto }) {
  await goto()
  await install(page)
  state.profile = { ...legacyProfile, revision: 4, applied_revision: 4 }
  state.operation = prepared
  await text(page, labels.outcomes.stale).waitFor()
  assert.equal(state.writes.length, 1, 'No Confirm using a changed serving profile')
}

async function unknownConfirmation({ page, state, goto }) {
  state.unknownConfirm = true
  await goto()
  await install(page)
  state.operation = prepared
  await text(page, labels.outcomes.unknown).waitFor()
  assert.equal(state.writes.length, 2)
  const checked = observePhase(page, 'prepared')
  await refresh(page)
  await checked
  assert.ok(await button(page, labels.install).isDisabled())
  assert.equal(state.writes.length, 2, 'The consumed authorization never retries an unknown Confirm')
}

async function sessionChanged({ page, state, goto }) {
  await goto()
  await install(page)
  await page.evaluate(() => localStorage.setItem('token', 'synthetic-only-replaced-session'))
  state.operation = prepared
  await text(page, labels.outcomes.cancelled).waitFor()
  assert.equal(state.writes.length, 1, 'Different session cannot dispatch Confirm')
}

async function rollbackProof({ page, state, goto }) {
  state.runtime = priorRuntime
  state.operation = { ...prepared, phase: 'rollback_unknown' }
  await goto()
  await running(page).waitFor()
  await text(page, labels.lastConfirmed).waitFor()
  assert.ok(await button(page, labels.install).isDisabled())
  assert.equal(await section(page).getByText(priorArchive.version, { exact: true }).count(), 1)

  // A journal acknowledgement is useful, but a stale or mismatched profile must not look current.
  state.operation = { ...prepared, phase: 'rolled_back' }
  state.profile = { ...legacyProfile, applied_revision: 2 }
  const read = Promise.all([observePhase(page, 'rolled_back'), waitForRead(page, base + '/profile')])
  await refresh(page)
  await read
  await running(page).waitFor()

  state.profile = legacyProfile
  await refresh(page)
  await running(page, priorArchive.version).waitFor()
  assert.equal(await running(page, archive.version).count(), 0)
  assert.equal(state.writes.length, 0)
}

const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null }, logLevel: 'error',
})
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined })
  const allScenarios = [
    ['oci-source', 'one Install gesture, exact automatic Confirm, then separate runtime/profile proof', exactReplacement],
    ['archive-source', 'one-click repeat replacement from an active archive without choosing its own digest', repeatArchiveReplacement],
    ['stale-source', 'unsupported and stale catalog cannot enqueue twice', unavailableAndStale],
    ['reload', 'prepared state after reload never resumes a previous Install gesture', noResumeAfterReload],
    ['cancel', 'changing engine type disarms a selected installation and cannot send Confirm', navigateWithoutConfirm],
    ['baseline', 'the fresh serving profile must match the one reviewed at Install', staleBaseline],
    ['unknown-confirm', 'an unknown Confirm is never submitted again after a read', unknownConfirmation],
    ['session', 'changing sessions prevents automatic Confirm', sessionChanged],
    ['rollback-proof', 'uncertain and acknowledged rollback require exact prior profile readback', rollbackProof],
  ]
  const scenarios = process.argv[2] ? allScenarios.filter(([key]) => key === process.argv[2]) : allScenarios
  assert.ok(scenarios.length, 'Unknown archive scenario key')
  for (const [, label, check] of scenarios) {
    const f = await fixture(browser, origin)
    try {
      await check(f)
      assert.deepEqual(f.state.outside, [])
      assert.deepEqual(f.state.errors, [])
      console.log('PASS ' + label)
    } finally { await f.page.close() }
  }
} finally {
  await browser?.close()
  await server.close()
}

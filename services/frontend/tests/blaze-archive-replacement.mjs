// Production bundle and loopback synthetic API only. No DEV, registry calls, subscriptions or actual node actions.
// Set WAYLANE_VISUAL_BUILD=build from services/frontend before an integrated browser run.
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'
const build = process.env.WAYLANE_VISUAL_BUILD
assert.ok(build, 'Expected an exact production build, not a dev server.')
await access(resolve(build, 'index.html'))
const { serverInfo } = JSON.parse(await readFile('public/statics/locales/en.json', 'utf8'))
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
const capabilities = ['blazecore.private-socks.v1', 'blazecore.native-config', 'blazecore.management.v1', 'blazecore.access.v1',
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
  if (path === '/api/cores/server-assignments') return { assignments: [{
    ...state.runtime, node_uuid: uuid, engine: 'blazecore', core_version: state.runtime.reported_version,
    runtime_status: 'running', config_id: null, profile_revision: 3, name: null,
  }] }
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

const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null }, logLevel: 'error',
})
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined })
  // Even a legacy node advertising archive replacement and an old server returning
  // a preparable archive must never cause the browser to present or resume it.
  for (const [label, runtime, operation] of [
    ['OCI', legacy, null], ['previous archive', priorRuntime, priorReceipt], ['prepared before upgrade', legacy, prepared],
    ['pending confirmation', legacy, { ...prepared, phase: 'confirming' }],
  ]) {
    const { page, state, goto } = await fixture(browser, origin)
    Object.assign(state, { runtime, operation })
    try {
      await goto()
      await page.getByText(serverInfo.changeHint, { exact: true }).waitFor({ timeout: 8000 })
      const content = await page.locator('body').innerText()
      assert.ok(content.includes('BlazeCore ' + runtime.reported_version))
      assert.doesNotMatch(content, /sha256:|[0-9a-f]{64}|v0\.91/)
      assert.ok(!state.reads.includes(availableVersions))
      assert.ok(!state.reads.includes(replacement + '/releases'))
      assert.deepEqual(state.writes, [])
      assert.deepEqual(state.outside, [])
      assert.deepEqual(state.errors, [])
      console.log('PASS image-only core settings for ' + label)
    } finally { await page.close() }
  }
} finally {
  await browser?.close()
  await server.close()
}

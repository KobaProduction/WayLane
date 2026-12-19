// Run only with the coordinated production acceptance: WAYLANE_VISUAL_BUILD=build node tests/node-subscription-sync.mjs
// Origin-local synthetic API. No real subscriptions, nodes, credentials or requests leave the fixture.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const node = '073608d0-76ea-4dcf-b24a-457143644caf'
const unsupportedNode = '825057b9-ea9e-4d26-b680-1cb772738a61'
const registry = '/api/node-registry/nodes'
const syncPath = uuid => '/api/node-registry/' + uuid + '/xray/subscriptions/sync'
const admin = (scope, updateCore = true) => ({
  id: 2, username: 'Synthetic operator', status: 'active', role: { id: 2, is_owner: false, permissions: {
    nodes: { read: true, update_core: updateCore }, subscriptions: { read: { scope } },
  } },
})
const nodeRow = (node_uuid, display_name, capabilities) => ({
  node_uuid, display_name, capabilities, connection_mode: 'discovery', status: 'approved', node_version: 'fixture',
  node_image: null, observed_ip: null, reported_ipv4: null, reported_ipv6: null, last_seen_at: null, machine_metrics: null,
})
const nodes = [
  nodeRow(node, 'Synthetic Xray Node', ['xray.protobuf.binary']),
  nodeRow(unsupportedNode, 'Synthetic BlazeCore-only Node', ['blazecore protobuf']),
]
const observed = (fields = {}) => ({
  node_uuid: node, engine: 'xray', source_core_id: 17, generation: 7, applied_generation: 7, status: 'applied', ...fields,
})
const dict = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const labels = dict.nodes.subscriptionSync
const token = 'synthetic-only-node-subscription-sync'

async function fixture(browser, origin, actor = admin(2)) {
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  page.setDefaultTimeout(20000)
  await page.addInitScript(testToken => {
    localStorage.setItem('token', testToken)
    localStorage.setItem('i18nextLng', 'en')
  }, token)
  await page.routeWebSocket('**/*', socket => socket.close())
  const state = { next: observed(), action: 'queued', readCount: 0, posts: [], extraWrites: [], errors: [] }
  page.on('pageerror', error => state.errors.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    const { pathname, origin: destination } = new URL(request.url())
    if (origin !== destination) return route.abort()
    if (!pathname.startsWith('/api/')) return route.continue()
    if ([syncPath(node), syncPath(unsupportedNode)].includes(pathname)) return replySync(route, pathname, state)
    if (request.method() !== 'GET' && request.method() !== 'HEAD') {
      state.extraWrites.push(pathname)
      return route.abort()
    }
    if (pathname === '/api/admin') return route.fulfill({ json: actor })
    const registration = nodes.find(item => pathname === registry + '/' + item.node_uuid)
    if (registration) return route.fulfill({ json: registration })
    return route.fulfill({ json: {} })
  })
  return { page, state, goto: (uuid = node) => page.goto(origin + '/#/nodes/registry/' + uuid + '?tab=operations') }
}

async function replySync(route, path, state) {
  const request = route.request()
  if (request.method() === 'GET') {
    state.readCount++
    const value = path === syncPath(node) ? state.next
      : observed({ node_uuid: unsupportedNode, source_core_id: null, generation: null, applied_generation: null, status: 'unsupported' })
    return route.fulfill({ json: value })
  }
  assert.equal(path, syncPath(node))
  assert.equal(request.method(), 'POST')
  const body = request.postDataJSON()
  state.posts.push(body)
  state.submitted?.resolve()
  if (state.hold) await state.hold.promise
  if (state.action === 'conflict') {
    state.next = observed({ source_core_id: 19, generation: 14, applied_generation: 14, status: 'ready' })
    return route.fulfill({ status: 409, json: { detail: 'Synthetic stale generation' } })
  }
  if (state.action === 'wrong-receipt') {
    return route.fulfill({ status: 202, json: { node_uuid: unsupportedNode, engine: 'xray', source_core_id: 17, generation: 8, status: 'queued' } })
  }
  const queued = { node_uuid: node, engine: 'xray', source_core_id: body.expected_source_core_id, generation: body.expected_generation + 1 }
  state.next = { ...queued, applied_generation: body.expected_generation, status: 'pending' }
  return route.fulfill({ status: 202, json: { ...queued, status: 'queued' } })
}

const action = page => page.getByRole('button', { name: labels.action, exact: true })
const expand = async page => {
  await action(page).click()
  const confirmation = page.getByRole('alertdialog', { name: labels.confirmTitle })
  await confirmation.waitFor()
  return confirmation
}
const confirm = dialog => dialog.getByRole('button', { name: labels.confirm, exact: true })
const cancel = dialog => dialog.getByRole('button', { name: labels.cancel, exact: true })
const text = (page, message) => page.getByText(message, { exact: true })
const refresh = page => page.getByRole('button', { name: labels.refresh, exact: true }).click()
const clean = ({ errors, extraWrites }) => {
  assert.deepEqual(errors, [])
  assert.deepEqual(extraWrites, [])
}

async function confirmExactlyOnce({ page, state, goto }) {
  await goto()
  await text(page, labels.alreadyCurrent).waitFor()
  const first = await expand(page)
  assert.equal(await first.getByText(node, { exact: false }).count(), 1)
  await cancel(first).click()
  assert.deepEqual(state.posts, [])
  const dialog = await expand(page)
  state.hold = Promise.withResolvers()
  state.submitted = Promise.withResolvers()
  try {
    await confirm(dialog).click()
    await state.submitted.promise
    assert.equal(await confirm(dialog).isDisabled(), true)
    await page.keyboard.press('Escape')
    assert.equal(await dialog.isVisible(), true)
  } finally { state.hold.resolve() }
  await dialog.waitFor({ state: 'hidden' })
  await text(page, labels.queued).waitFor()
  assert.deepEqual(state.posts, [{ expected_generation: 7, expected_source_core_id: 17, confirmed: true }])
  await refresh(page)
  await text(page, labels.queued).waitFor()
  assert.equal(await text(page, labels.applied).count(), 0)
  state.next = observed({ generation: 8, applied_generation: 7, status: 'applied' })
  await refresh(page)
  await text(page, labels.unavailable).waitFor()
  assert.equal(await text(page, labels.applied).count(), 0)
  state.next = observed({ generation: 8, applied_generation: 8, status: 'applied' })
  await refresh(page)
  await text(page, labels.applied).waitFor()
  assert.equal(state.posts.length, 1)
  clean(state)
}

async function conflictNeedsNewConfirmation({ page, state, goto }) {
  state.action = 'conflict'
  await goto()
  await confirm(await expand(page)).click()
  await text(page, labels.needsRefresh).waitFor()
  assert.equal(state.posts.length, 1)
  assert.equal(state.readCount, 2)
  const fresh = await expand(page)
  await fresh.getByText('19', { exact: true }).waitFor()
  await fresh.getByText('14', { exact: true }).waitFor()
  await cancel(fresh).click()
  assert.equal(state.posts.length, 1)
  clean(state)
}

async function lostReceiptRefreshesWithoutResending({ page, state, goto }) {
  state.action = 'wrong-receipt'
  await goto()
  await confirm(await expand(page)).click()
  await text(page, labels.unknownResult).waitFor()
  assert.equal(await action(page).isDisabled(), true)
  assert.equal(state.posts.length, 1)
  assert.equal(state.readCount, 2)
  assert.equal(await text(page, labels.applied).count(), 0)
  await refresh(page)
  await text(page, labels.alreadyCurrent).waitFor()
  assert.equal(state.posts.length, 1)
  clean(state)
}

async function unsupportedAndMalformed({ page, state, goto }) {
  await goto(unsupportedNode)
  await text(page, labels.unsupported).waitFor()
  assert.equal(await action(page).isDisabled(), true)
  state.next = observed({ engine: 'unexpected-engine' })
  await goto()
  await text(page, labels.unavailable).waitFor()
  assert.equal(await action(page).isDisabled(), true)
  assert.deepEqual(state.posts, [])
  clean(state)
}

async function confirmedUnlinkedProfile({ page, state, goto }) {
  state.next = observed({ source_core_id: null, status: 'ready' })
  await goto()
  const dialog = await expand(page)
  await dialog.getByText(labels.localProfile, { exact: true }).waitFor()
  await confirm(dialog).click()
  await text(page, labels.queued).waitFor()
  assert.deepEqual(state.posts, [{ expected_generation: 7, expected_source_core_id: null, confirmed: true }])
  clean(state)
}

async function noAccess({ page, state, goto }) {
  await goto()
  await page.getByRole('heading', { name: 'Synthetic Xray Node', exact: true }).waitFor()
  assert.equal(await page.getByRole('region', { name: labels.title }).count(), 0)
  assert.equal(state.readCount, 0)
  assert.deepEqual(state.posts, [])
  clean(state)
}

const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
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
  for (const [scenario, actor] of [
    [confirmExactlyOnce, admin(2)], [conflictNeedsNewConfirmation, admin(2)], [lostReceiptRefreshesWithoutResending, admin(2)],
    [unsupportedAndMalformed, admin(2)], [confirmedUnlinkedProfile, admin(2)], [noAccess, admin(1)], [noAccess, admin(2, false)],
  ]) {
    const subject = await fixture(browser, origin, actor)
    try { await scenario(subject) } finally { await subject.page.close() }
  }
  console.log('PASS synthetic single-node Xray subscription sync: confirmation, exact scope, queued/report, stale, uncertain, unsupported and rights')
} finally {
  await browser?.close()
  await server.close()
}

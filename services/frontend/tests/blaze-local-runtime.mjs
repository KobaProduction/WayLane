// Launcher: scripts/local-dev/blaze_editor_e2e.py pipes isolated fixture data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { request } from 'node:https'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const fixture = JSON.parse(readFileSync(0, 'utf8'))
const { backendPort, ca, configId, nodeId, token, portB } = fixture
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
assert(uuid.test(configId) && uuid.test(nodeId))
assert(Number.isInteger(backendPort) && backendPort >= 1024 && backendPort <= 65535)
assert(Number.isInteger(portB) && portB >= 1024 && portB <= 65535 && portB !== backendPort)
assert(ca.startsWith('-----BEGIN CERTIFICATE-----\n'))
assert(/^[A-Za-z0-9_.-]+$/.test(token))
const endpoint = '/api/core-configurations/blazecore/' + configId
const probeEndpoint = '/__waylane_e2e__/listeners'
const exactRoutes = new Set([
  'GET ' + endpoint,
  'GET ' + endpoint + '/assignments',
  'POST ' + endpoint + '/apply-plan',
  'PUT ' + endpoint + '/assign',
  'PUT ' + endpoint + '/editor-document',
  'GET ' + probeEndpoint,
])

function fixtureProxy(req, res, next) {
  const relative = req.url ?? ''
  if (!relative.startsWith('/api/') && !relative.startsWith('/__waylane_e2e__/')) return next()
  const receipt = relative.startsWith(endpoint + '/apply-plan/')
    ? relative.slice((endpoint + '/apply-plan/').length) : ''
  if (!exactRoutes.has(req.method + ' ' + relative) && !(req.method === 'GET' && uuid.test(receipt))) {
    res.writeHead(404).end()
    return
  }
  // Forward only the fixture's HTTP routes; no remote URLs, no redirect following,
  // no native Node credentials, normal certificate verification with just this CA.
  const upstream = request({
    hostname: '127.0.0.1', port: backendPort, path: relative, method: req.method,
    ca, rejectUnauthorized: true, timeout: 10000,
    headers: Object.fromEntries(['authorization', 'content-type', 'content-length'].flatMap(
      name => req.headers[name] ? [[name, req.headers[name]]] : [],
    )),
  }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers['content-type'] ? { 'content-type': response.headers['content-type'] } : {})
    response.pipe(res)
  })
  upstream.on('timeout', () => upstream.destroy(new Error('Fixture HTTP timed out')))
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502)
    res.end('Isolated FastAPI connection failed')
  })
  req.pipe(upstream)
}

process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.VITE_BASE_API = '/'
process.env.BASE_URL = '/'
const frontend = fileURLToPath(new URL('../', import.meta.url))
const server = await createServer({
  root: frontend,
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false, watch: null },
  plugins: [{ name: 'waylane-local-runtime-smoke', configureServer(vite) {
    vite.middlewares.use(fixtureProxy)
  }}],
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
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(20000)
  const errors = []
  const commits = []
  let latestReceipt = null
  let latestPlan = null
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', req => {
    if (new URL(req.url()).pathname === endpoint + '/assign' && req.method() === 'PUT') {
      commits.push(req.postDataJSON())
    }
  })
  page.on('response', async res => {
    if (!res.ok() || !new URL(res.url()).pathname.startsWith(endpoint + '/apply-plan/')) return
    const receipt = await res.json().catch(() => null)
    if (!receipt) return
    if (receipt.status === 'ready') latestPlan = receipt
    if (receipt.status === 'applied') latestReceipt = receipt
  })
  await page.route('**/*', route => {
    const { origin: targetOrigin } = new URL(route.request().url())
    return targetOrigin === origin ? route.continue() : route.abort()
  })
  const denied = await page.request.get(origin + endpoint + '/assignments')
  assert.equal(denied.status(), 401, 'editor route must retain real authentication')
  await page.addInitScript(({ origin, token }) => {
    if (location.origin === origin) localStorage.setItem('token', token)
  }, { origin, token })
  await page.goto(origin + '/tests/blaze-local-runtime.html?config=' + configId)
  await page.getByRole('heading', { name: 'Local runtime smoke' }).waitFor()
  const dialog = page.getByRole('dialog')

  async function until(label, action, accept, timeout = 35000) {
    const deadline = Date.now() + timeout
    let value
    do {
      value = await action()
      if (accept(value)) return value
      await new Promise(resolve => setTimeout(resolve, 300))
    } while (Date.now() < deadline)
    throw Error(label + ' did not reach expected state: ' + JSON.stringify(value))
  }
  const assignmentData = () => page.evaluate(() => window.localRuntimeSmoke.assignments())
  const listenerState = () => page.evaluate(() => window.localRuntimeSmoke.listenerState())
  const expectListeners = expected => until(
    'Native loopback listener probe', listenerState, actual => JSON.stringify(actual) === JSON.stringify(expected),
  )

  await until('Synthetic Node applied its managed baseline over WSS', assignmentData,
    data => data.targets.some(target => target.node_uuid === nodeId && target.generation === 1), 65000)
  assert.deepEqual(await listenerState(), [false, false], 'before any assignment')
  let previousProfile = 0
  let previousGeneration = 0n
  async function review(button) {
    latestPlan = latestReceipt = null
    await page.getByRole('button', { name: button, exact: true }).click()
    await Promise.race([
      dialog.waitFor({ timeout: 60000 }),
      page.getByRole('alert').filter({ hasText: 'Node plan not ready:' }).waitFor({ timeout: 60000 }).then(async () => {
        throw Error(await page.getByRole('alert').filter({ hasText: 'Node plan not ready:' }).textContent())
      }),
    ])
    await dialog.getByText('Hot Swap', { exact: true }).waitFor()
    const plan = await until('Native ready receipt', async () => latestPlan, Boolean)
    assert.equal(plan.mode, 'swap', 'the native candidate must receive a real Hot Swap plan')
    return plan
  }
  async function apply(button, expected, restore = false, settingsOnly = false) {
    const count = commits.length
    const mode = await review(button)
    if (settingsOnly) {
      assert.deepEqual(mode.sections, ['settings'])
      assert.deepEqual(mode.objects, [{ section: 'settings', name: 'reload_grace_secs', operation: restore ? 'removed' : 'added' }])
    }
    const applyButton = dialog.getByRole('button', { name: /Apply to verified nodes/ })
    if (mode.disruptive) {
      assert(await applyButton.isDisabled(), 'disruptive mode needs explicit consent')
      await dialog.getByRole('checkbox').check()
    }
    await applyButton.click()
    await dialog.getByText(restore ? 'Previous profile restored' : 'Applied', { exact: true }).waitFor({ timeout: 42000 })
    assert.equal(commits.length, count + 1, 'exactly one confirmation PUT')
    assert.equal(commits[count].operation_id, mode.operation_id)
    assert.equal(commits[count].node_uuid, nodeId)
    assert.equal(commits[count].confirm_disruption, !!mode.disruptive)
    const receipt = await until('Definitive applied receipt', async () => latestReceipt,
      value => value?.operation_id === mode.operation_id)
    assert.equal(receipt.epoch, mode.epoch, 'same runtime process epoch')
    assert(BigInt(receipt.native_generation) > BigInt(mode.native_generation), 'native CAS advanced on the same core')
    const after = await until('Persisted applied profile', assignmentData, data =>
      data.items.some(item => item.node_uuid === nodeId && item.status === 'applied' && item.profile_revision > previousProfile))
    const row = after.items.find(item => item.node_uuid === nodeId)
    assert.equal(row.profile_revision, previousProfile + 1)
    assert.equal(row.applied_revision, row.profile_revision)
    assert(BigInt(row.native_generation) > previousGeneration, 'native generations advance across commits')
    previousProfile = row.profile_revision
    previousGeneration = BigInt(row.native_generation)
    await expectListeners(expected)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    console.log(`Applied local profile v${previousProfile}; generation=${previousGeneration}; listener state=${expected.join('/')}`)
  }

  await review('Review runtime change')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(commits.length, 0)
  assert.deepEqual(await listenerState(), [false, false], 'cancelled preview must not modify listeners')
  await apply('Review runtime change', [true, false])
  const beforeGrace = await page.evaluate(() => window.localRuntimeSmoke.metadata())
  const grace = await page.evaluate(revision => window.localRuntimeSmoke.changeGrace(revision), beforeGrace.revision)
  assert.equal(grace.revision, beforeGrace.revision + 1)
  await apply('Review runtime change', [true, false], false, true)
  await apply('Review previous profile', [true, false], true, true)
  const config = await page.evaluate(() => window.localRuntimeSmoke.metadata())
  const edited = await page.evaluate(({ revision, port }) => window.localRuntimeSmoke.changePort(revision, port), { revision: config.revision, port: portB })
  assert.equal(edited.editor_format, 'json-v1')
  assert.equal(edited.revision, config.revision + 1)
  assert.deepEqual(await listenerState(), [true, false], 'saving an edit alone must not modify the runtime')
  await apply('Review runtime change', [false, true])
  await apply('Review previous profile', [true, false], true)
  assert.deepEqual(errors, [])
  console.log('Real dialog: review/cancel, isolated settings-only Hot Swap and rollback, edited-port Hot Swap and rollback verified.')
} finally {
  await browser?.close()
  await server.close()
}

// Opt-in: scripts/local-dev/xray_editor_e2e.py passes a synthetic, ephemeral local Panel.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { request } from 'node:https'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const fixture = JSON.parse(readFileSync(0, 'utf8'))
const { backendPort, ca, token, core, node, pa, pb } = fixture
assert(Number.isInteger(backendPort) && backendPort >= 1024 && backendPort <= 65535)
assert(Number.isInteger(core) && core > 0 && /^[a-f0-9-]{36}$/.test(node))
assert(ca.startsWith('-----BEGIN CERTIFICATE-----') && /^[A-Za-z0-9_.-]+$/.test(token))
const profile = '/api/core/' + core
const history = '/api/cores/history/xray/' + core
const assignments = '/api/node-registry/cores/' + core + '/assignments'
const apply = profile + '/assignments/' + node + '/apply'
const status = '/api/node-registry/nodes/' + node + '/xray'
const allowed = new Set([
  '/api/admin',
  profile,
  history,
  history + '/1/draft',
  assignments,
  status,
  apply + '/receipt',
  '/__fixture__/traffic/1',
  '/__fixture__/traffic/2',
])
const writes = []
function proxy(req, res, next) {
  const relative = req.url ?? ''
  if (!relative.startsWith('/api/') && !relative.startsWith('/__fixture__/')) return next()
  const url = new URL(relative, 'http://127.0.0.1')
  const okGet = req.method === 'GET' && allowed.has(url.pathname)
  const okSave = req.method === 'PUT' && url.pathname === profile && url.search === '?restart_nodes=false'
  const okApply =
    req.method === 'POST' &&
    url.pathname === apply &&
    url.searchParams.get('expected_revision') === '3' &&
    url.searchParams.get('expected_generation') === '1'
  if (!okGet && !okSave && !okApply) {
    // Shell-only, unrelated providers do not get a real backend route. The
    // profile, history, target, save, apply, status and traffic are never stubbed.
    if (req.method === 'GET' && url.pathname !== status && !allowed.has(url.pathname)) {
      const stub = url.pathname.includes('preset')
        ? []
        : { items: [], cores: [], nodes: [], rules: [], count: 0, total: 0 }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(stub))
      return
    }
    res.writeHead(403).end()
    return
  }
  if (okApply || okSave) writes.push({ action: okApply ? 'apply' : 'save', search: url.search })
  const upstream = request(
    {
      hostname: '127.0.0.1',
      port: backendPort,
      path: relative,
      method: req.method,
      ca,
      rejectUnauthorized: true,
      timeout: 10000,
      headers: Object.fromEntries(
        ['authorization', 'content-type', 'content-length'].flatMap((k) =>
          req.headers[k] ? [[k, req.headers[k]]] : [],
        ),
      ),
    },
    (response) => {
      res.writeHead(response.statusCode ?? 502, {
        'content-type': response.headers['content-type'] ?? 'application/json',
      })
      response.pipe(res)
    },
  )
  upstream.on('timeout', () => upstream.destroy())
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502)
    res.end('Loopback Panel unavailable')
  })
  req.pipe(upstream)
}
process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.VITE_BASE_API = '/'
process.env.BASE_URL = '/'
const messages = JSON.parse(readFileSync(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const t = (key) => messages[key] ?? key.split('.').reduce((value, k) => value?.[k], messages) ?? key
const btn = (scope, key) => scope.getByRole('button', { name: t(key), exact: true })
const frontend = fileURLToPath(new URL('../', import.meta.url))
const server = await createServer({
  root: frontend,
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false, watch: null },
  plugins: [
    {
      name: 'isolated-xray-editor',
      configureServer(vite) {
        vite.middlewares.use(proxy)
      },
    },
  ],
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch().catch((error) => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  page.setDefaultTimeout(22000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.routeWebSocket('**/*', (ws) => ws.close())
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  const unauth = await page.request.get(origin + assignments)
  assert.equal(unauth.status(), 401)
  const read = async (path) => {
    const response = await page.request.get(origin + path, { headers: { authorization: 'Bearer ' + token } })
    assert.equal(response.status(), 200, path)
    return response.json()
  }
  const until = async (label, check) => {
    const deadline = Date.now() + 45000
    while (Date.now() < deadline) {
      const result = await check()
      if (result) return result
      await new Promise((r) => setTimeout(r, 200))
    }
    throw Error('Timed out: ' + label)
  }
  const proof = async (gen, port) => {
    const found = await until('native traffic ' + gen, async () => {
      const v = await read('/__fixture__/traffic/' + gen)
      return v.generation === gen && v
    })
    assert.deepEqual(found, { generation: gen, a: gen === 1, b: gen === 2, config_port: port })
  }
  await proof(1, pa)
  await until('first real Node receipt', async () => {
    const v = await read(status)
    return v.runtime_status === 'running' && v.applied_generation === 1
  })
  console.log('Baseline: generation 1 has real loopback traffic on A only.')
  await page.addInitScript(
    ({ token, origin }) => {
      if (location.origin === origin) {
        localStorage.setItem('token', token)
        localStorage.setItem('i18nextLng', 'en')
      }
    },
    { token, origin },
  )
  await page.goto(origin + '/#/nodes/cores/' + core)
  const ui = page.locator('[data-core-engine]')
  const currentName = ui.getByRole('textbox', { name: t('coreConfigModal.namePlaceholder'), exact: true })
  await currentName.waitFor()
  assert.equal(await currentName.inputValue(), 'Local configuration A')
  await btn(ui, 'coreEditor.presentation.history').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /^v1 ·/ }).click()
  await dialog.getByRole('button', { name: t('coreEditor.presentation.restore') + ' v1', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(writes, [])
  const saved = page.waitForResponse((r) => new URL(r.url()).pathname === profile && r.request().method() === 'PUT')
  await btn(ui, 'save').click()
  const result = await saved
  assert.equal(result.status(), 200, 'real save: ' + (result.ok() ? 'ok' : await result.text()))
  const body = await result.json()
  const cfg = typeof body.config === 'string' ? JSON.parse(body.config) : body.config
  assert.equal(body.revision, 3)
  assert.equal(cfg.inbounds[0].port, pb)
  assert.equal((await read(status)).applied_generation, 1)
  assert.deepEqual(
    writes.map((x) => x.action),
    ['save'],
  )
  await ui.getByRole('tab', { name: t('coreEditor.blaze.assignments'), exact: true }).click()
  const row = ui.locator('[data-core-assignment-target="' + node + '"]')
  const deploy = btn(row, 'coreEditor.xrayAssignments.deploy')
  const confirm = page.getByRole('dialog', { name: t('coreEditor.xrayAssignments.confirmTitle'), exact: true })
  await deploy.click()
  await btn(confirm, 'cancel').click()
  await confirm.waitFor({ state: 'hidden' })
  assert.deepEqual(
    writes.map((x) => x.action),
    ['save'],
  )
  assert.equal((await read(status)).generation, 1)
  await deploy.click()
  const pending = page.waitForResponse((r) => new URL(r.url()).pathname === apply && r.request().method() === 'POST')
  await btn(confirm, 'coreEditor.xrayAssignments.confirm').click()
  const answer = await pending
  assert.equal(answer.status(), 200, 'targeted deploy: ' + (answer.ok() ? 'ok' : await answer.text()))
  const op = new URL(answer.url()).searchParams.get('operation_id')
  assert.match(op ?? '', /^[0-9a-f-]{36}$/)
  assert.deepEqual(await answer.json(), { queued_nodes: 1, status: 'queued', operation_id: op })
  await page.reload()
  await ui.getByRole('tab', { name: t('coreEditor.blaze.assignments'), exact: true }).click()
  await btn(ui, 'coreEditor.xrayAssignments.checkStatus').waitFor()
  assert.equal(await btn(ui, 'coreEditor.xrayAssignments.deploy').count(), 0, 'resumed attempt is read-only')
  await proof(2, pb)
  await until('matching real Node receipt', async () => {
    const v = await read(status)
    return v.generation === 2 && v.applied_generation === 2 && v.runtime_status === 'running'
  })
  const readback = page.waitForResponse((r) => new URL(r.url()).pathname === apply + '/receipt' && r.request().method() === 'GET')
  await btn(ui, 'coreEditor.xrayAssignments.checkStatus').click()
  const receipt = await (await readback).json()
  assert.equal(receipt.matched, true)
  assert.equal(receipt.operation_id, op)
  assert.equal(receipt.node_uuid, node)
  assert.equal(receipt.saved_revision, 3)
  assert.equal(receipt.source_core_id, core)
  assert.equal(receipt.generation, 2)
  assert.equal(receipt.applied_generation, 2)
  await ui
    .getByRole('status')
    .filter({ hasText: t('coreEditor.xrayAssignments.applied').replace('{{generation}}', '2') })
    .waitFor()
  assert.deepEqual(
    writes.map((x) => x.action),
    ['save', 'apply'],
  )
  assert.deepEqual(errors, [])
  console.log(
    'PASS real editor history → revision 3 Save → cancel → explicit generation 2 deploy → exact receipt; actual private HTTP traffic moved from A to B.',
  )
} finally {
  await browser?.close()
  await server.close()
}

// From services/frontend: node tests/blaze-assignment.mjs
// Exercise the real dialog and HTTP client, never a deployed API or a working node.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.VITE_BASE_API = '/'
process.env.BASE_URL = '/'
const server = await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false, watch: null },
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
  const failures = []
  page.on('pageerror', error => failures.push(error.message))
  let receipt
  let puts
  let stale = false
  let loseConfirmation = false
  let previewCount
  let receiptReads
  let request
  await page.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) return route.abort()
    if (url.pathname === '/__fixture__/saved/apply-plan' && req.method() === 'POST') {
      previewCount += 1
      request = req.postDataJSON()
      return route.fulfill({ json: receipt })
    }
    if (url.pathname === '/__fixture__/saved/assign' && req.method() === 'PUT') {
      puts.push(req.postDataJSON())
      if (loseConfirmation) return route.fulfill({ status: 503 })
      return stale ? route.fulfill({ status: 409, json: { detail: 'Plan expired or superseded' } })
        : route.fulfill({ json: { status: 'pending' } })
    }
    if (url.pathname.startsWith('/__fixture__/saved/apply-plan/')) {
      receiptReads.push({ path: url.pathname, method: req.method() })
      if (url.pathname !== '/__fixture__/saved/apply-plan/ticket' || req.method() !== 'GET') return route.abort()
      const operation = loseConfirmation && receiptReads.length === 1 ? 'unrelated-ticket' : 'ticket'
      return route.fulfill({ json: { operation_id: operation, status: 'applied' } })
    }
    return req.method() === 'GET' ? route.continue() : route.abort()
  })
  const target = { node_uuid: 'test-node', expected_generation: 3, expected_profile_revision: 7, expected_config_revision: 4 }
  const dialog = page.getByRole('dialog')
  async function load(mode, width, lang = 'en') {
    receipt = { operation_id: 'ticket', epoch: 'test-epoch', native_generation: '51', mode,
      disruptive: mode === 'swap', status: 'ready', sections: ['routing'],
      objects: [{ section: 'routing', name: 'Local/'.repeat(16), operation: 'changed' }] }
    if (mode === 'legacy-missing-capability') {
      receipt = { operation_id: 'legacy-ticket', status: 'error', error_code: 'unsupported_mode' }
    }
    puts = []
    receiptReads = []
    previewCount = 0
    request = null
    await page.setViewportSize({ width, height: 800 })
    await page.goto(origin + '/tests/blaze-assignment.html?lang=' + lang)
    await dialog.waitFor()
    assert.deepEqual(request, target)
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    assert.equal(puts.length, 0)
  }
  await load('swap', 390, 'ru')
  await dialog.getByText('Hot Swap', { exact: true }).waitFor()
  const apply = dialog.getByRole('button', { name: /Применить на проверенных нодах/ })
  assert.equal(await apply.isDisabled(), true)
  await dialog.getByRole('checkbox').check()
  await apply.click()
  await dialog.getByText('Применено', { exact: true }).waitFor()
  assert.deepEqual(puts, [{ ...target, operation_id: 'ticket', confirm_disruption: true }])
  await load('reload', 1280)
  await dialog.getByText('Hot Reload', { exact: true }).waitFor()
  assert.equal(await dialog.getByText('Hot Swap').count(), 0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(puts.length, 0)
  await load('patch', 1280)
  await dialog.getByText('Hot Patch', { exact: true }).waitFor()
  stale = true
  const confirm = dialog.getByRole('button', { name: /Apply to verified nodes/ })
  await confirm.click()
  await dialog.getByRole('alert').filter({ hasText: /State changed/ }).waitFor()
  assert.equal(await confirm.count(), 0)
  assert.deepEqual(puts, [{ ...target, operation_id: 'ticket', confirm_disruption: false }])
  stale = false
  loseConfirmation = true
  await load('patch', 1280)
  await confirm.click()
  await dialog.getByRole('status').filter({ hasText: /confirmation is unverified/i }).waitFor()
  assert.equal(await confirm.count(), 0)
  await dialog.getByText('Applied', { exact: true }).waitFor()
  assert.equal(previewCount, 1)
  assert.deepEqual(puts, [{ ...target, operation_id: 'ticket', confirm_disruption: false }])
  assert.deepEqual(receiptReads, [
    { path: '/__fixture__/saved/apply-plan/ticket', method: 'GET' },
    { path: '/__fixture__/saved/apply-plan/ticket', method: 'GET' },
  ])
  loseConfirmation = false
  await load('unknown', 390)
  await dialog.getByText('Unsupported runtime build').waitFor()
  assert.equal(await confirm.count(), 0)
  assert.deepEqual(puts, [])
  await load('legacy-missing-capability', 1280)
  await dialog.getByText('Unsupported runtime build', { exact: true }).waitFor()
  assert.equal(await confirm.count(), 0)
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  assert.equal(previewCount, 1)
  assert.deepEqual(puts, [], 'Legacy/no-capability target never submits a write or selects a fallback')
  assert.deepEqual(receiptReads, [])
  assert.deepEqual(failures, [])
  console.log('BlazeCore dialog: modern swap, canceled reload, stale patch, ambiguous confirmation, and unsupported/no-write passed.')
} finally {
  await browser?.close()
  await server.close()
}

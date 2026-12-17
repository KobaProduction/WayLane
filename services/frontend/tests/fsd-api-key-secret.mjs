// Run from services/frontend: node tests/fsd-api-key-secret.mjs
// All API traffic is locally intercepted. The only copied strings are synthetic markers.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const marker = { create: 'fixture-only-created-marker', reissue: 'fixture-only-reissued-marker' }
const owner = { id: 1, username: 'Fixture owner', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
const row = { id: 42, name: 'Fixture existing key', admin_id: 1, api_key_trimmed: 'fixture...', created_at: '2026-01-03T00:00:00Z', status: 'active', inherit_permissions: true }
const reads = {
  '/api/admin': owner, '/api/admins': { admins: [owner], total: 1 },
  '/api/admins/simple': { admins: [owner], total: 1 }, '/api/admin-roles/simple': [],
  '/api/api_keys': { api_keys: [row], total: 1 },
}
const locale = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const msg = key => locale[key] ?? key.split('.').reduce((entry, part) => entry?.[part], locale) ?? key
const button = (parent, key) => parent.getByRole('button', { name: msg(key), exact: true })
const posted = []
const rejected = []
const browserErrors = []

function apiFixture(route, origin) {
  const request = route.request()
  const { origin: destination, pathname } = new URL(request.url())
  const method = request.method()
  if (destination !== origin) return route.abort()
  if (['GET', 'HEAD'].includes(method)) {
    if (!pathname.startsWith('/api/')) return route.continue()
    return route.fulfill({ json: reads[pathname] ?? { total: 0, items: [] } })
  }
  if (method === 'POST' && pathname === '/api/api_key') {
    posted.push({ pathname, body: request.postDataJSON() })
    return route.fulfill({ json: { ...row, id: 43, name: 'Fixture created key', api_key: marker.create } })
  }
  if (method === 'POST' && pathname === '/api/api_key/42/revoke') {
    posted.push({ pathname })
    return route.fulfill({ json: { ...row, api_key: marker.reissue } })
  }
  rejected.push(pathname)
  return route.abort()
}

async function setupPage(browser, origin) {
  const context = await browser.newContext({ locale: 'en-US', reducedMotion: 'reduce', serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => browserErrors.push(error.message))
  await page.addInitScript(() => {
    localStorage.setItem('i18nextLng', 'en')
    window.fixtureCopy = { values: [], unavailable: false }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async value => {
        if (window.fixtureCopy.unavailable) throw new Error('Synthetic clipboard error')
        window.fixtureCopy.values.push(value)
      },
    } })
    document.execCommand = () => false
  })
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.route('**/*', route => apiFixture(route, origin))
  return page
}

async function openCreatedKey(page) {
  await button(page, 'apiKeys.createKey').click()
  const dialog = page.getByRole('dialog', { name: msg('apiKeys.createKey'), exact: true })
  await dialog.getByPlaceholder(msg('apiKeys.name'), { exact: true }).fill('Fixture created key')
  await button(dialog, 'create').click()
  return dialog
}

async function openReissuedKey(page) {
  await button(page, 'actions').click()
  await page.getByRole('menuitem', { name: msg('apiKeys.revoke'), exact: true }).click()
  const confirmation = page.getByRole('alertdialog', { name: msg('apiKeys.revokeTitle'), exact: true })
  await button(confirmation, 'confirm').click()
  return page.getByRole('alertdialog', { name: msg('apiKeys.apiKey'), exact: true })
}

async function assertCopy(page, dialog, expected, padded) {
  const input = dialog.locator('input[readonly].font-mono')
  await input.waitFor()
  assert.equal(await input.inputValue(), expected)
  assert.equal(await input.evaluate(field => field.closest('div.flex.items-center.gap-2')?.className), padded ? 'flex items-center gap-2 py-2' : 'flex items-center gap-2')
  await input.click()
  assert.deepEqual(await input.evaluate(field => [field.selectionStart, field.selectionEnd]), [0, expected.length])
  const copy = button(dialog, 'apiKeys.apiKeyCopy')
  assert.equal(await copy.getAttribute('title'), msg('apiKeys.apiKeyCopy'))
  const checkIcon = copy.locator('svg.lucide-check')
  await copy.focus()
  await page.keyboard.press('Enter')
  await checkIcon.waitFor()
  assert.equal(await page.evaluate(() => window.fixtureCopy.values.at(-1)), expected)
  const copiedAt = Date.now()
  await copy.locator('svg.lucide-copy').waitFor({ timeout: 5000 })
  assert.ok(Date.now() - copiedAt >= 1500, 'success feedback must remain visible for roughly two seconds')
}

async function assertClosed(page, dialog) {
  await button(dialog, 'close').first().click()
  await dialog.waitFor({ state: 'hidden' })
  const markersLeaked = await page.evaluate(markers => {
    const values = [...document.querySelectorAll('input')].map(input => input.value)
    const storage = [localStorage, sessionStorage].flatMap(area => Object.values(area))
    return markers.some(marker => [...values, ...storage, document.body.innerText].some(value => value.includes(marker)))
  }, Object.values(marker))
  assert.equal(markersLeaked, false, 'closing must remove plaintext from DOM and leave no stored copy')
}

async function assertFailedCopy(page, dialog) {
  await page.evaluate(() => { window.fixtureCopy.unavailable = true })
  await button(dialog, 'apiKeys.apiKeyCopy').click()
  const error = msg('copyFailed') === 'copyFailed' ? 'Failed to copy content' : msg('copyFailed')
  await page.locator('[data-sonner-toast]').getByText(error, { exact: true }).waitFor()
  assert.equal(await button(dialog, 'apiKeys.apiKeyCopy').locator('svg.lucide-check').count(), 0)
}

process.env.VITE_BASE_API = '/'
process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.BASE_URL = '/'
const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null }, logLevel: 'error',
})
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch().catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  const page = await setupPage(browser, origin)
  await page.goto(origin + '/#/api-keys')
  const created = await openCreatedKey(page)
  await assertCopy(page, created, marker.create, false)
  await assertClosed(page, created)
  const reissued = await openReissuedKey(page)
  await assertCopy(page, reissued, marker.reissue, true)
  await assertFailedCopy(page, reissued)
  await assertClosed(page, reissued)
  assert.deepEqual(await page.evaluate(() => window.fixtureCopy.values), [marker.create, marker.reissue])
  assert.deepEqual(posted.map(record => record.pathname), ['/api/api_key', '/api/api_key/42/revoke'])
  assert.equal(posted[0].body.name, 'Fixture created key')
  assert.equal(posted[0].body.admin_id, owner.id)
  assert.deepEqual(rejected, [], 'no other write is allowed')
  assert.deepEqual(browserErrors, [])
  console.log('API_KEY_SECRET_PARITY_PASS create + reissue, keyboard and read-only, success/failure, two-second feedback, exact synthetic write boundaries')
} finally {
  await browser?.close()
  await server.close()
}

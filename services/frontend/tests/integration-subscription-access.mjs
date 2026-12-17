import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { captureVisual, openFixtureServer, setupVisualPage } from './fsd-visual-parity.mjs'
import { accessApi, accessPath, accessReads, accessSnapshot, accessTabs, obsoleteAccess } from './integration-access-fixture.mjs'

process.env.VITE_BASE_API = '/'
process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.BASE_URL = '/'

const dictionary = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const label = key => dictionary[key] ?? key.split('.').reduce((value, part) => value?.[part], dictionary) ?? key
const owner = { id: 1, username: 'Integration fixture owner', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
const limited = (settings) => ({
  id: 2, username: 'Integration read-only operator', status: 'active',
  role: { id: 2, name: 'Reader', is_owner: false, permissions: { subscriptions: { read: true }, ...(settings ? { settings: { read: true } } : {}) } },
})
const fixtureUuid = '1c6ec3a6-d1f8-471c-90b0-e6468bd70af1'
const fixturePublic = 'cfd0c640-1d3f-4fa2-a7f3-37ea6724e432'
const legacyUrl = 'https://compatibility.example.invalid/sub/synthetic-marker'
const fixtureLinks = {
  public_uuid: fixturePublic, url: 'https://access.example.invalid/s/' + fixturePublic,
  generation: 3, legacy_url: legacyUrl, legacy_expires_at: '2027-01-01T00:00:00Z', legacy_last_used_at: null,
}
const fixtureSubscriptions = {
  limit: 30, offset: 0, total: 1,
  items: [{
    uuid: fixtureUuid, managed: false, entitlement: 'active', entitlement_revision: 1,
    technical_status: null, expire_at: null, traffic_limit: null, effective_device_limit: null,
    device_tracking: false, device_limit: null,
  }],
}
const preview = {
  decision: 'normal_subscription', status: 200, matched_rule_id: null, language: 'en', preview_title: null,
  preview_lines: [], response_headers: {}, effective_client_format: 'links_base64', format_source: 'native_rule',
  delivery_rule_pattern: null, wire_format: 'links_base64', reason: null, internal_status: 200,
  matches: [], sources: { fixture: 'synthetic-only' }, preset: null, body: 'fixture preview body', preview_text: null,
  note: 'Fixture response, no subscription endpoint invoked',
}
const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null }, logLevel: 'error',
})

async function routeRequest(route, origin, admin, state, allowMutation) {
  const request = route.request()
  const url = new URL(request.url())
  if (url.origin !== origin) return route.abort()
  const path = url.pathname
  const method = request.method()
  if (!['GET', 'HEAD'].includes(method)) {
    if (allowMutation && method === 'PUT' && path === accessApi) {
      const body = request.postDataJSON()
      state.puts.push(body)
      if (state.puts.length === 1) {
        state.snapshot = {
          ...state.snapshot, etag: 'fixture-concurrent-revision',
          config: { ...state.snapshot.config, profile_title: 'Concurrent fixture title', update_interval: 72 },
        }
        return route.fulfill({ status: 409, json: { detail: 'Synthetic concurrent update' } })
      }
      if (state.puts.length === 2 && body?.etag === state.snapshot.etag) {
        state.snapshot = { ...body, etag: 'fixture-confirmed-revision' }
        return route.fulfill({ json: state.snapshot })
      }
    }
    if (allowMutation && method === 'POST' && path === accessApi + '/preview') {
      state.previews.push(request.postDataJSON())
      return route.fulfill({ json: preview })
    }
    state.forbidden.push(method + ' ' + path)
    return route.abort()
  }
  if (!path.startsWith('/api/')) return route.continue()
  state.reads.push(path)
  if (obsoleteAccess(path)) {
    state.forbidden.push(method + ' ' + path)
    return route.fulfill({ status: 404, json: { detail: 'Retired fixture route' } })
  }
  if (path === '/api/admin') return route.fulfill({ json: admin })
  if (path === accessApi) return route.fulfill({ json: state.snapshot })
  if (path in accessReads) return route.fulfill({ json: accessReads[path] })
  if (path === '/api/subscriptions') return route.fulfill({ json: fixtureSubscriptions })
  if (path === '/api/subscriptions/' + fixtureUuid + '/links') return route.fulfill({ json: fixtureLinks })
  return route.fulfill({ json: { items: [], total: 0, settings: {}, notification_settings: {} } })
}

async function newFixture(browser, origin, admin, allowMutation = false) {
  const page = await browser.newPage({ locale: 'en-US', colorScheme: 'light', serviceWorkers: 'block' })
  const state = { snapshot: structuredClone(accessSnapshot), reads: [], puts: [], previews: [], forbidden: [], errors: [] }
  await setupVisualPage(page)
  page.setDefaultTimeout(20000)
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'en'))
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.route('**/*', route => routeRequest(route, origin, admin, state, allowMutation))
  page.on('pageerror', error => state.errors.push(error.message))
  return { page, state }
}

const action = (page, key) => page.getByRole('button', { name: label(key), exact: true })
const titleInput = page => page.getByPlaceholder(label('settings.subscriptions.general.profileTitlePlaceholder'), { exact: true })
const checkClean = state => {
  assert.deepEqual(state.forbidden, [], 'No obsolete or unexpected API writes')
  assert.deepEqual(state.errors, [], 'No runtime errors')
}
let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  const app = path => origin + '/#' + path
  browser = await chromium.launch().catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  const edit = await newFixture(browser, origin, owner, true)
  const { page, state } = edit
  const accessNavigation = page.getByRole('navigation', { name: label('subscriptionAccess.tabsLabel'), exact: true })
  await page.goto(app(accessPath))
  await titleInput(page).waitFor()
  assert.equal(await titleInput(page).inputValue(), 'Fixture default profile')
  assert.equal(await action(page, 'accessEditor.save').isDisabled(), true)
  const hrefs = await accessNavigation.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')))
  assert.deepEqual(hrefs, accessTabs.map(tab => '#' + accessPath + (tab ? '/' + tab : '')))
  await captureVisual(page, 'integration-access-owner-general')

  await titleInput(page).fill('Unsaved local profile title')
  await action(page, 'accessEditor.save').click()
  const conflict = page.getByRole('alert').filter({ hasText: label('subscriptionResponsePolicy.ui.errorConflict') }).filter({ hasText: 'update_interval' })
  await conflict.waitFor()
  assert.equal(await titleInput(page).inputValue(), 'Unsaved local profile title', '409 cannot overwrite the draft')
  assert.equal(state.snapshot.config.profile_title, 'Concurrent fixture title')
  assert.deepEqual(state.puts.map(body => body.etag), [accessSnapshot.etag], 'No implicit retry')
  assert.ok(state.reads.filter(path => path === accessApi).length >= 2, '409 fetches authoritative revision')
  await captureVisual(page, 'integration-access-etag-conflict')

  page.once('dialog', dialog => dialog.accept())
  await action(page, 'cancel').click()
  await conflict.waitFor({ state: 'hidden' })
  assert.equal(await titleInput(page).inputValue(), 'Concurrent fixture title')
  await titleInput(page).fill('Retry against fresh fixture revision')
  await action(page, 'accessEditor.save').click()
  await page.getByText(label('subscriptionAccess.ui.status.saved'), { exact: true }).waitFor()
  assert.deepEqual(state.puts.map(body => body.etag), [accessSnapshot.etag, 'fixture-concurrent-revision'])
  assert.deepEqual(state.puts.map(body => body.config.update_interval), [48, 72], 'Explicit reset preserves concurrent update')
  assert.equal(state.snapshot.config.profile_title, 'Retry against fresh fixture revision')

  await titleInput(page).fill('Draft visible only to simulator')
  await accessNavigation.locator('[href="#' + accessPath + '/simulator"]').click()
  await action(page, 'subscriptionResponsePolicy.ui.previewRun').click()
  await page.getByRole('heading', { name: /HTTP 200.*links_base64/ }).waitFor()
  assert.equal(state.previews.length, 1)
  assert.equal(state.previews[0].draft.profile_title, 'Draft visible only to simulator')
  assert.equal(state.previews[0].webhook, 'local')
  assert.equal(state.puts.length, 2, 'Preview cannot persist an edit')
  assert.equal(state.snapshot.config.profile_title, 'Retry against fresh fixture revision')
  await captureVisual(page, 'integration-access-simulator')
  checkClean(state)
  await page.close()

  const read = await newFixture(browser, origin, limited(true))
  await read.page.goto(app(accessPath))
  await titleInput(read.page).waitFor()
  assert.equal(await titleInput(read.page).isDisabled(), true)
  assert.equal(await action(read.page, 'accessEditor.save').count(), 0)
  assert.equal(await read.page.locator('[href="#' + accessPath + '/notifications"]').count(), 0)
  await read.page.goto(app(accessPath + '/hwid'))
  await read.page.waitForURL(app('/subscriptions'))
  await read.page.goto(app(accessPath + '/notifications'))
  await read.page.waitForURL(app('/subscriptions'))
  await read.page.getByText(fixtureUuid, { exact: true }).waitFor()
  await action(read.page, 'subscriptionLinks.title').click()
  const links = read.page.getByRole('dialog', { name: label('subscriptionLinks.title'), exact: true })
  await links.locator('#legacy-url').waitFor()
  assert.equal(await links.locator('#legacy-url').inputValue(), legacyUrl)
  assert.equal(await links.locator('#legacy-url').getAttribute('readonly'), '')
  assert.ok(read.state.reads.includes('/api/subscriptions/' + fixtureUuid + '/links'))
  await captureVisual(read.page, 'integration-pasarguard-alias-read-only')
  checkClean(read.state)
  assert.deepEqual(read.state.puts, [])
  await read.page.close()

  const denied = await newFixture(browser, origin, limited(false))
  await denied.page.goto(app(accessPath + '/response-policies'))
  await denied.page.waitForURL(app('/subscriptions'))
  await denied.page.getByText(fixtureUuid, { exact: true }).waitFor()
  assert.ok(!denied.state.reads.includes(accessApi), 'A denied role must not query protected content')
  checkClean(denied.state)
  console.log('WAYLANE_ACCESS_PASS canonical tabs, exact two ETag requests and conflict recovery, simulator-only POST, read-only and denied roles, PasarGuard alias, no old API')
} finally {
  await browser?.close()
  await server.close()
}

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
  role: { id: 2, name: 'Reader', is_owner: false, permissions: { subscriptions: { read: { scope: 2 }, update: { scope: 1 } }, hwids: { read: { scope: 1 }, delete: { scope: 1 } }, ...(settings ? { settings: { read: true } } : {}) } },
})
const fixtureUuid = '1c6ec3a6-d1f8-471c-90b0-e6468bd70af1'
const fixturePublic = 'cfd0c640-1d3f-4fa2-a7f3-37ea6724e432'
const legacyUrl = 'https://compatibility.example.invalid/sub/synthetic-marker'
const fixtureLinks = {
  public_uuid: fixturePublic, url: 'https://access.example.invalid/s/' + fixturePublic,
  generation: 3, link_revision: 4, legacy_active: true, legacy_url: legacyUrl, legacy_expires_at: '2027-01-01T00:00:00Z', legacy_last_used_at: null,
}
const fixtureSubscriptions = {
  limit: 30, offset: 0, total: 1,
  items: [{
    uuid: fixtureUuid, managed: false, entitlement: 'active', entitlement_revision: 1,
    technical_status: null, expire_at: null, traffic_limit: null, effective_device_limit: null,
    device_tracking: false, device_limit: null, group_ids: [],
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
  if (path === '/api/subscriptions/group-options') return route.fulfill({ json: {
    groups: Array.from({ length: 18 }, (_, i) => ({ id: i + 1, name: 'Group ' + (i + 1) })), total: 18,
  } })
  if (path === '/api/subscriptions/' + fixtureUuid) return route.fulfill({ json: {
    ...fixtureSubscriptions.items[0], technical_status: 'active', edit_version: admin.role.is_owner ? 'v1' : null,
    allowed_actions: admin.role.is_owner
      ? ['subscriptions.update', 'subscriptions.revoke_sub', 'subscriptions.reset_usage', 'hwids.read', 'hwids.delete']
      : [],
    used_traffic: 1073741824, traffic_limit: 4294967296, device_count: 1, device_tracking: true,
    device_limit: 3, effective_device_limit: 3, inherited_device_tracking: true, inherited_device_limit: 5,
  } })
  if (path === '/api/subscriptions/' + fixtureUuid + '/devices') return route.fulfill({ json: {
    devices: [{ hwid: 'demo-hwid', device_model: 'Fixture device',
      tunnel_traffic: { upload: '10485760', download: '20971520', peers: 2 } }], count: 1,
  } })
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
async function checkLinkUpdates(page, detail) {
  const linksTab = detail.getByRole('tab', { name: label('subscriptionActions.links'), exact: true })
  const links = detail.getByRole('tabpanel', { name: label('subscriptionActions.links'), exact: true })
  const writes = []
  let current = fixtureLinks
  await page.route('**/api/subscriptions/' + fixtureUuid + '/links', route => {
    if (route.request().method() !== 'PUT') return route.fallback()
    const body = route.request().postDataJSON()
    assert.equal(body.link_revision, current.link_revision)
    writes.push(body)
    if (body.legacy_url?.endsWith('/unverified-link')) return route.fulfill({ status: 422, json: { detail: 'Unverified' } })
    current = {
      ...current, link_revision: current.link_revision + 1, generation: current.generation + Number(body.keep_previous),
      public_uuid: body.keep_previous ? fixtureUuid : current.public_uuid,
      url: body.keep_previous ? 'https://access.example.invalid/s/' + fixtureUuid : current.url,
      legacy_url: body.keep_previous ? current.url : body.legacy_url, legacy_expires_at: body.legacy_expires_at,
    }
    return route.fulfill({ json: current })
  })
  await linksTab.click()
  assert.equal(await links.locator('#public-uuid').getAttribute('readonly'), '')
  assert.equal(await links.locator('#legacy-url').getAttribute('readonly'), null)
  await action(links, 'save').click()
  await links.getByRole('button', { name: label('save'), exact: true }).and(page.locator(':disabled')).waitFor()
  assert.equal(writes[0].public_uuid, fixturePublic)
  await action(links, 'subscriptionLinks.remove').click()
  await action(page.getByRole('alertdialog'), 'subscriptionLinks.remove').click()
  await action(links, 'subscriptionLinks.migrate').click()
  const confirmation = page.getByRole('alertdialog')
  const expiry = confirmation.locator('input[type="datetime-local"]')
  const remaining = await expiry.evaluate(input => new Date(input.value).getTime() - Date.now())
  assert.ok(Math.abs(remaining - 7 * 86400000) < 120000)
  await captureVisual(page, 'subscription-migration-mobile')
  await action(confirmation, 'cancel').click()
  assert.equal(writes.length, 2)
  await action(links, 'subscriptionLinks.migrate').click()
  await expiry.fill('2033-12-19T15:00')
  const chosen = await expiry.evaluate(input => new Date(input.value).toISOString())
  await action(confirmation, 'subscriptionLinks.confirm').click()
  await confirmation.waitFor({ state: 'hidden' })
  assert.equal(await links.locator('#legacy-url').inputValue(), fixtureLinks.url)
  assert.equal(await linksTab.getAttribute('aria-selected'), 'true')
  assert.equal(writes[2].keep_previous, true)
  assert.equal(writes[2].legacy_url, null)
  assert.equal(writes[2].public_uuid, fixturePublic)
  assert.equal(writes[2].legacy_expires_at, chosen)
  const previous = links.locator('#legacy-url')
  await previous.fill(legacyUrl)
  await action(links, 'save').click()
  await action(confirmation, 'cancel').click()
  assert.equal(writes.length, 3)
  await action(links, 'save').click()
  await action(confirmation, 'subscriptionLinks.replace').click()
  await confirmation.waitFor({ state: 'hidden' })
  assert.equal(writes[3].legacy_url, legacyUrl)
  assert.equal(writes[3].keep_previous, false)
  const primary = await links.locator('#current-url').inputValue()
  await action(links, 'subscriptionLinks.remove').click()
  await action(confirmation, 'subscriptionLinks.remove').click()
  await confirmation.waitFor({ state: 'hidden' })
  assert.equal(await previous.inputValue(), '')
  await previous.fill(primary)
  await links.getByText(label('subscriptionLinks.sameAddress')).waitFor()
  assert.ok(await action(links, 'subscriptionLinks.bind').isDisabled())
  await action(links, 'cancel').click()
  assert.equal(await previous.inputValue(), '')
  assert.ok(await action(links, 'subscriptionLinks.migrate').isEnabled())
  await previous.fill('https://old.example.invalid/sub/unverified-link')
  await action(links, 'subscriptionLinks.bind').click()
  await links.getByText(label('subscriptionLinks.invalid')).waitFor()
  await previous.fill(legacyUrl)
  await captureVisual(page, 'manual-previous-link-mobile')
  await action(links, 'subscriptionLinks.bind').click()
  await action(links, 'subscriptionLinks.remove').waitFor()
  assert.equal(await links.locator('#current-url').inputValue(), primary)
  assert.equal(await previous.inputValue(), legacyUrl)
  assert.equal(writes[6].keep_previous, false)
}

async function checkSubscriptionPanels(browser, origin) {
  const { page, state } = await newFixture(browser, origin, owner)
  await page.goto(origin + '/#/subscriptions?subscription=' + fixtureUuid)
  const detail = page.getByRole('dialog')
  const tab = key => detail.getByRole('tab', { name: label(key), exact: true })
  const traffic = detail.locator('#subscription-traffic-limit')
  await detail.getByText('1 / 3', { exact: true }).waitFor()
  await detail.getByText('1 GiB / 4 GiB', { exact: true }).waitFor()
  const limit = detail.getByRole('textbox', { name: label('subscriptionDevices'), exact: true })
  assert.equal(await limit.inputValue(), '3')
  await limit.fill('')
  assert.equal(await limit.getAttribute('placeholder'), label('accessEditor.inherited') + ' (5)')
  await traffic.fill('8')
  await captureVisual(page, 'subscription-overview')
  const reset = () => action(detail, 'subscriptionResetDevices')
  await reset().click()
  await detail.getByRole('alert').getByText(label('subscriptionResetDevicesWarning')).waitFor()
  await action(detail, 'cancel').click()
  assert.equal(await traffic.inputValue(), '8')
  assert.equal(await detail.getByRole('checkbox').count(), 0)
  await tab('groups').click()
  const group = detail.getByRole('checkbox', { name: 'Group 2', exact: true })
  await group.click()
  await captureVisual(page, 'subscription-groups')
  assert.ok(!state.reads.some(path => path.endsWith('/links') || path.endsWith('/devices')))
  await tab('subscriptionActions.links').click()
  const expiry = detail.getByLabel(label('subscriptionLinks.expiry'), { exact: true })
  await expiry.fill('2032-04-04T11:00')
  await tab('subscriptionManageDevices').click()
  await detail.getByText('Fixture device').waitFor()
  await detail.getByText(/WireGuard \/ AmneziaWG history · Peers 2/).waitFor()
  await detail.getByText(/30 MiB/).waitFor()
  await reset().click()
  await detail.getByRole('alert').getByText(label('subscriptionResetDevicesWarning')).waitFor()
  await action(detail, 'cancel').click()
  assert.equal(await page.getByRole('dialog').count(), 1)
  await action(detail, 'subscriptionDeleteDevice').click()
  await detail.getByRole('alert').waitFor()
  assert.equal(await page.getByRole('alertdialog').count(), 0)
  await action(detail, 'cancel').click()
  await tab('subscriptionActions.links').click()
  assert.equal(await expiry.inputValue(), '2032-04-04T11:00')
  await page.setViewportSize({ width: 390, height: 844 })
  await captureVisual(page, 'subscription-links-mobile')
  await tab('general').click()
  assert.equal(await traffic.inputValue(), '8')
  const copy = await action(detail, 'subscriptionActions.copy').boundingBox()
  const tabs = await detail.getByRole('tablist').boundingBox()
  assert.ok(Math.abs(copy.width - tabs.width) < 2, 'Copy action spans the narrow overview')
  await captureVisual(page, 'subscription-general-mobile')
  await tab('groups').click()
  assert.equal(await group.isChecked(), true)
  const footer = detail.getByRole('button', { name: label('save'), exact: true })
  await footer.scrollIntoViewIfNeeded()
  const choices = await group.boundingBox()
  assert.ok((await footer.boundingBox()).y >= choices.y + choices.height, 'Footer does not overlap group choices')
  await captureVisual(page, 'subscription-groups-mobile')
  await tab('general').click()
  assert.equal(await limit.inputValue(), '')
  await action(detail, 'subscriptionOperator.actions.reissue').click()
  await detail.getByRole('alert').waitFor()
  await action(detail, 'cancel').click()
  assert.equal(await traffic.inputValue(), '8')
  await checkLinkUpdates(page, detail)
  await tab('general').click()
  assert.equal(await traffic.inputValue(), '8')
  const requests = []
  await page.route('**/api/subscriptions/' + fixtureUuid + '/devices/reset', route => {
    requests.push(route.request().method())
    return route.fulfill({ json: {} })
  })
  await reset().click()
  await action(detail, 'confirm').click()
  await page.getByText(label('subscriptionDevicesReset'), { exact: true }).waitFor()
  assert.deepEqual(requests, ['POST'])
  checkClean(state)
  await page.close()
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
  await checkSubscriptionPanels(browser, origin)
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
  await accessNavigation.locator('[href="#' + accessPath + '/response-policies"]').click()
  const eventKey = 'subscriptionResponsePolicy.ui.reason.legacy_link'
  await action(page, eventKey).click()
  await page.getByRole('textbox', { name: label(eventKey) }).fill('Refresh and replace your link')
  await captureVisual(page, 'integration-access-migration-preset')
  await accessNavigation.locator('[href="#' + accessPath + '/simulator"]').click()
  await page.locator('select').filter({ has: page.locator('option[value="legacy_link"]') }).selectOption('legacy_link')
  await action(page, 'subscriptionResponsePolicy.ui.previewRun').click()
  await page.getByRole('heading', { name: /HTTP 200.*links_base64/ }).waitFor()
  assert.equal(state.previews.length, 1)
  assert.equal(state.previews[0].reason, 'legacy_link')
  assert.ok(Object.values(state.previews[0].draft.response_policy.legacy_link).includes('Refresh and replace your link'))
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
  await read.page.getByRole('link', { name: new RegExp(fixtureUuid) }).click()
  const detail = read.page.getByRole('dialog')
  assert.equal(await action(detail, 'subscriptionResetDevices').count(), 0)
  await detail.getByRole('tab', { name: label('subscriptionActions.links'), exact: true }).click()
  const links = detail.getByRole('tabpanel', { name: label('subscriptionActions.links'), exact: true })
  assert.equal(await read.page.getByRole('dialog').count(), 1)
  assert.equal(await detail.getByRole('tab', { name: label('subscriptionManageDevices') }).count(), 0)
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

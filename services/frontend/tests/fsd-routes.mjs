// Run on the FSD worktree from services/frontend: node tests/fsd-routes.mjs
// Real Vite application/SPA routing; completely synthetic, read-only APIs.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { captureVisual, openFixtureServer, setupVisualPage } from './fsd-visual-parity.mjs'

process.env.VITE_BASE_API = '/'
process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.BASE_URL = '/'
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
  const admin = { id: 1, username: 'Fixture owner', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
  const summary = { total: 0, count: 0, items: [], admins: [], roles: [], groups: [], rules: [], events: [], policies: [] }
  const historyNode = { id: 21, name: 'FSD Fixture History Node', status: 'connected', core_id: null }
  const scenarios = Object.fromEntries([
    'invalid_link', 'device_limit', 'hwid_required', 'unsupported_client', 'rate_limited', 'access_denied', 'bot_unavailable',
  ].map(key => [key, { title: 'Example message', lines: ['Fixture text'] }]))
  const json = {
    '/api/admins': summary,
    '/api/hosts': [],
    '/api/inbounds/details': [],
    '/api/host-balancers': [],
    '/api/api_keys': { total: 0, api_keys: [] },
    '/api/admin-roles': summary,
    '/api/admin-roles/simple': [],
    '/api/business-analytics/catalog': { nodes: [historyNode], subscriptions: [], catalog_truncated: false },
    '/api/business-analytics/nodes': {
      source: 'node_usages', truncated: false, direction_available: true,
      rows: [1, 2].map(day => ({
        period_start: new Date(Date.UTC(2026, 0, day)).toISOString(),
        node_id: historyNode.id, node_name: historyNode.name, total_bytes: day * 1024 ** 3,
        upload: null, download: null,
      })),
    },
    '/api/node-registry/analytics/summary': {
      billing_authoritative: false, traffic_kind: 'cumulative_xray_stats_not_bandwidth_speed',
      nodes: [], registered_nodes: 0, fresh_wss_nodes: 0,
    },
    '/api/node-registry/analytics/usage/hours': { billing_authoritative: false, granularity: 'hour', rows: [] },
    '/api/subscriptions': summary,
    '/api/groups': {
      ...summary, total: 2,
      groups: [
        { id: 21, name: 'FSD Fixture Alpha', inbound_tags: [], is_disabled: false, total_users: 0 },
        { id: 22, name: 'FSD Fixture Beta', inbound_tags: [], is_disabled: true, total_users: 0 },
      ],
    },
    '/api/subscription_templates': [],
    '/api/client_templates': { total: 0, templates: [] },
    '/api/settings': { subscription: { update_interval: 48 } },
    '/api/settings/general': {},
    '/api/subscription-firewall': {
      enabled: false, scenarios, webhook_enabled: false, webhook_url: null, device_check_url: null,
    },
    '/api/subscription-firewall/device-events': [],
    '/api/subscription-firewall/device-events/summary': {},
    '/api/subscription-response-policies': {
      revision: 1, config: { enabled: false, rules: [], notices: {}, external_denial_codes: [] },
    },
  }
  const readLocale = async language =>
    JSON.parse(await readFile(new URL(`../public/statics/locales/${language}.json`, import.meta.url), 'utf8'))
  const locale = await readLocale('en')
  const message = (key, dictionary = locale) =>
    dictionary[key] ?? key.split('.').reduce((value, part) => value?.[part], dictionary) ?? key
  const applicationUrl = path => origin + '/#' + path
  const heading = (page, title) => page.getByRole('heading', { level: 1, name: message(title), exact: true })

  async function createFixture(currentAdmin, size) {
    const page = await browser.newPage({ locale: 'en-US', colorScheme: 'light', serviceWorkers: 'block' })
    await setupVisualPage(page, size)
    page.setDefaultTimeout(20000)
    await page.addInitScript(() => {
      if (!localStorage.getItem('i18nextLng')) localStorage.setItem('i18nextLng', 'en')
    })
    await page.routeWebSocket('**/*', socket => socket.close())
    const fatal = []
    const writes = []
    const reads = new Set()
    page.on('pageerror', error => fatal.push(error.message))
    await page.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      // The isolated Vite origin is the only permitted browser destination.
      if (url.origin !== origin) return route.abort()
      if (!['GET', 'HEAD'].includes(request.method())) {
        if (url.pathname.startsWith('/api/')) writes.push(url.pathname)
        return route.abort()
      }
      if (!url.pathname.startsWith('/api/')) return route.continue()
      reads.add(url.pathname)
      if (url.pathname === '/api/admin') {
        return currentAdmin
          ? route.fulfill({ json: currentAdmin, headers: { etag: '"fixture"' } })
          : route.fulfill({ status: 401, json: { detail: 'Not authenticated' } })
      }
      return route.fulfill({ json: json[url.pathname] ?? summary, headers: { etag: '"fixture"' } })
    })
    return { page, fatal, writes, reads }
  }

  function assertClean(fixture, label) {
    assert.deepEqual(fixture.fatal, [], `${label}: browser errors`)
    assert.deepEqual(fixture.writes, [], `${label}: attempted API writes`)
  }

  async function follow(page, from, to, title) {
    await page.goto(applicationUrl(from))
    await page.waitForURL(applicationUrl(to))
    if (title) await heading(page, title).waitFor()
    assert.equal(new URL(page.url()).hash, '#' + to)
  }

  const owner = await createFixture(admin)
  const { page, reads } = owner
  const visit = (path, title) => follow(page, path, path, title)

  async function captureExtraVisual(name) {
    if (process.env.WAYLANE_VISUAL_QUIET) await page.waitForTimeout(1100)
    await captureVisual(page, name)
  }

  async function captureExtraSettings() {
    await visit('/settings/hwid', 'settings.hwid.title')
    await page.getByRole('heading', { name: message('settings.hwid.limits.title'), exact: true }).waitFor()
    await captureExtraVisual('extra-desktop-hwid')
    await visit('/api-keys', 'apiKeys.title')
    await page.getByRole('button', { name: message('apiKeys.createKey'), exact: true }).click()
    const apiForm = page.getByRole('dialog', { name: message('apiKeys.createKey'), exact: true })
    await apiForm.getByPlaceholder(message('apiKeys.name'), { exact: true }).waitFor()
    await captureExtraVisual('extra-desktop-api-key-form')
    await apiForm.getByRole('button', { name: message('apiKeys.expireDate'), exact: true }).click()
    await page.locator('[data-radix-popper-content-wrapper] [role="dialog"]').waitFor()
    await captureExtraVisual('extra-desktop-api-key-calendar')
    await page.keyboard.press('Escape')
    await apiForm.getByRole('button', { name: message('cancel'), exact: true }).click()
  }

  async function captureExtraHosts() {
    const hostsRead = page.waitForResponse(response => new URL(response.url()).pathname === '/api/hosts' && response.ok())
    await visit('/hosts', 'hosts')
    await hostsRead
    await captureExtraVisual('extra-desktop-hosts-list')
    await page.getByRole('button', { name: message('hostsDialog.addHost'), exact: true }).click()
    const hostForm = page.getByRole('dialog', { name: message('hostsDialog.addHost'), exact: true })
    await hostForm.getByRole('button', { name: message('hostsDialog.transportSettingsAccordion'), exact: true }).click()
    for (const protocol of ['TCP', 'MASQUE']) {
      const tab = hostForm.getByRole('tab', { name: protocol, exact: true })
      await tab.click()
      await hostForm.getByRole('tab', { name: protocol, exact: true, selected: true }).waitFor()
      await captureExtraVisual('extra-desktop-host-' + protocol.toLowerCase())
    }
    await page.keyboard.press('Escape')
    await hostForm.waitFor({ state: 'hidden' })
    assertClean(owner, 'visual extras')
  }

  if (process.env.WAYLANE_VISUAL_EXTRA && process.env.WAYLANE_VISUAL_EXTRA !== 'hosts') await captureExtraSettings()
  if (process.env.WAYLANE_VISUAL_EXTRA && process.env.WAYLANE_VISUAL_EXTRA !== 'settings') await captureExtraHosts()

  async function captureHistoricalCommonRoutes() {
    await visit('/admins', 'admins.title')
    await captureVisual(page, 'common-desktop-admins')
    await visit('/groups', 'groups')
    await page.getByText('FSD Fixture Alpha', { exact: true }).waitFor()
    await page.getByText('FSD Fixture Beta', { exact: true }).waitFor()
    await captureVisual(page, 'common-desktop-groups')
    await visit('/subscriptions', 'subscriptions')
    await captureVisual(page, 'common-desktop-subscriptions')
    assertClean(owner, 'historical owner')
    const guest = await createFixture(null, 'mobile')
    await follow(guest.page, '/login', '/login')
    await guest.page.getByText(message('login.loginYourAccount'), { exact: true }).waitFor()
    await captureVisual(guest.page, 'common-mobile-login')
    assertClean(guest, 'historical guest')
  }

  async function captureSettledDiagnostics() {
    await visit('/admins', 'admins.title')
    await page.waitForTimeout(1100)

    let releaseResponse
    let reportHeldRequest
    const release = new Promise(resolve => { releaseResponse = resolve })
    const heldRequest = new Promise(resolve => { reportHeldRequest = resolve })
    await page.route(url => url.origin === origin && url.pathname === '/api/groups', async route => {
      reportHeldRequest()
      await release
      await route.fallback()
    })
    await page.goto(applicationUrl('/groups'), { waitUntil: 'commit' })
    try {
      await Promise.race([heldRequest, new Promise((_, reject) => {
        const deadline = setTimeout(() => reject(new Error('Groups request was not held')), 5000)
        deadline.unref()
      })])
      const loader = await page.waitForFunction(() => {
        const candidate = [...document.querySelectorAll('div[style]')].find(el => {
          const box = el.getBoundingClientRect()
          return box.height === 3 && box.y === 0 && box.width > 8 &&
            getComputedStyle(el).backgroundColor === 'rgb(55, 93, 149)' &&
            Number(getComputedStyle(el).opacity) > 0
        })
        return candidate ? { height: candidate.getBoundingClientRect().height, color: getComputedStyle(candidate).backgroundColor } : null
      }, null, { timeout: 5000 })
      console.log('HELD_GROUPS_LOADER ' + JSON.stringify(await loader.jsonValue()))
    } finally { releaseResponse() }
    await heading(page, 'groups').waitFor()
    await page.getByText('FSD Fixture Alpha', { exact: true }).waitFor()
    await page.getByText('FSD Fixture Beta', { exact: true }).waitFor()
    await page.waitForTimeout(1100)
    await captureVisual(page, 'settled-desktop-groups')

    await visit('/statistics', 'statistics')
    await page.getByText(historyNode.name, { exact: true }).waitFor()
    const line = page.locator('svg .recharts-line-curve')
    await line.waitFor({ state: 'attached' })
    // Wait beyond the chart animation; the same full, unmasked viewport is captured.
    await page.waitForTimeout(2500)
    const series = await line.evaluateAll(lines => lines.map(path => ({
      stroke: path.getAttribute('stroke'), strokeWidth: path.getAttribute('stroke-width'),
      path: path.getAttribute('d'), renderedLength: path.getTotalLength(),
    })))
    assert.equal(series.length, 1)
    assert.equal(series[0].stroke, '#dc2626')
    assert.ok(series[0].renderedLength > 0)
    console.log('SETTLED_STATISTICS_SERIES ' + JSON.stringify(series))
    await captureVisual(page, 'settled-desktop-statistics')
    assertClean(owner, 'settled visual diagnostics')
  }

  async function runPrimaryRouteParity() {
  await visit('/admins', 'admins.title')
  await captureVisual(page, 'desktop-admins')
  await visit('/admin-roles', 'adminRoles.title')
  await visit('/api-keys', 'apiKeys.title')
  await page.getByRole('heading', { name: message('apiKeys.noKeys'), exact: true }).waitFor()
  await page.getByRole('button', { name: message('apiKeys.createKey'), exact: true }).waitFor()
  assert.equal(reads.has('/api/api_keys'), true)
  await captureVisual(page, 'desktop-api-keys')
  await visit('/statistics', 'statistics')
  await page.getByText(historyNode.name, { exact: true }).waitFor()
  await page.locator('svg .recharts-line-curve').waitFor({ state: 'attached' })
  assert.equal(reads.has('/api/business-analytics/catalog'), true)
  assert.equal(reads.has('/api/business-analytics/nodes'), true)
  await captureVisual(page, 'desktop-statistics')
  await visit('/groups', 'groups')
  await page.getByText('FSD Fixture Alpha', { exact: true }).waitFor()
  await page.getByText('FSD Fixture Beta', { exact: true }).waitFor()
  await captureVisual(page, 'desktop-groups-populated')
  await page.getByPlaceholder(message('search'), { exact: true }).fill('FSD Fixture Alpha')
  await page.getByText('FSD Fixture Beta', { exact: true }).waitFor({ state: 'hidden' })
  await page.getByText('FSD Fixture Alpha', { exact: true }).waitFor()
  await follow(page, '/templates', '/templates/subscriptions', 'templates.title')
  await page.getByRole('heading', { name: message('templates.noTemplates'), exact: true }).waitFor()
  await visit('/templates/client', 'clientTemplates.title')
  await page.getByRole('heading', { name: message('clientTemplates.noTemplates'), exact: true }).waitFor()
  assert.equal(reads.has('/api/groups'), true)
  assert.equal(reads.has('/api/subscription_templates'), true)
  assert.equal(reads.has('/api/client_templates'), true)
  await captureVisual(page, 'desktop-client-templates')
  await visit('/subscriptions', 'subscriptions')
  await captureVisual(page, 'desktop-subscriptions')
  await follow(page, '/settings', '/settings/general', 'settings.general.title')
  await visit('/settings/hwid', 'settings.hwid.title')
  await visit('/settings/webhook', 'settings.webhook.title')
  await visit('/settings/subscriptions', 'settings.subscriptions.title')
  await page.locator('input[value="48"]').first().waitFor()
  await captureVisual(page, 'desktop-subscription-settings')
  await visit('/subscriptions/devices', 'subscriptionDevicesWorkspace.title')
  await visit('/subscriptions/response-policies', 'subscriptionResponsePolicy.title')
  await visit('/subscriptions/response-policies?tab=messages&lang=ru', 'subscriptionResponsePolicy.title')
  await page.getByRole('tab', { name: message('subscriptionResponsePolicy.ui.messagesTab'), selected: true }).waitFor()
  const language = page.getByRole('combobox', { name: message('subscriptionResponsePolicy.ui.noticeLanguage') })
  assert.equal(await language.inputValue(), 'ru')
  await captureVisual(page, 'desktop-response-policy-messages')
  await follow(page, '/subscription-firewall', '/subscriptions/devices', 'subscriptionDevicesWorkspace.title')
  const legacyQuery = '?tab=preview&scenario=device_limit'
  await follow(page, '/subscription-firewall' + legacyQuery, '/subscriptions/devices' + legacyQuery, 'subscriptionDevicesWorkspace.title')
  assert.equal(reads.has('/api/admin'), true)
  assert.equal(reads.has('/api/settings'), true)
  assertClean(owner, 'owner')
  await page.close()

  const operator = await createFixture({
    id: 2, username: 'Fixture operator', status: 'active',
    role: {
      id: 2, name: 'Read-only', is_owner: false,
      permissions: { subscriptions: { read: true }, client_templates: { read: true }, api_keys: { read: true } },
    },
  })
  await follow(operator.page, '/admin-roles', '/subscriptions', 'subscriptions')
  await follow(operator.page, '/settings/general', '/subscriptions', 'subscriptions')
  await follow(operator.page, '/settings', '/settings/theme')
  await operator.page.getByText(message('theme.mode'), { exact: true }).waitFor()
  await follow(operator.page, '/templates', '/templates/client', 'clientTemplates.title')
  await follow(operator.page, '/api-keys', '/api-keys', 'apiKeys.title')
  await operator.page.getByRole('heading', { name: message('apiKeys.noKeys'), exact: true }).waitFor()
  assert.equal(await operator.page.getByRole('button', { name: message('apiKeys.createKey'), exact: true }).count(), 0)
  await follow(operator.page, '/subscriptions/devices', '/subscriptions/devices')
  await operator.page.getByRole('alert').filter({ hasText: message('subscriptionFirewall.ui.page.noAccess') }).waitFor()
  assert.equal(operator.reads.has('/api/settings'), false)
  assertClean(operator, 'restricted operator')
  await operator.page.close()

  const anonymous = await createFixture(null, 'mobile')
  const guest = anonymous.page
  const persian = await readLocale('fa')
  await follow(guest, '/admin-roles', '/login')
  await guest.getByText(message('login.loginYourAccount'), { exact: true }).waitFor()
  assert.equal(anonymous.reads.has('/api/admin'), true)
  assert.equal(anonymous.reads.has('/api/admin-roles'), false)
  await captureVisual(guest, 'mobile-login')
  await guest.getByRole('button', { name: message('setup.ownerAccess'), exact: true }).click()
  await guest.getByRole('tab', { name: message('setup.deleteOwnerShort'), exact: true }).click()
  await guest.getByPlaceholder(message('setup.deleteConfirm'), { exact: true }).waitFor()
  assert.equal(await guest.getByRole('button', { name: message('setup.deleteOwner'), exact: true }).isDisabled(), true)
  await captureVisual(guest, 'mobile-owner-delete-preview-only')
  await guest.getByRole('button', { name: message('login.backToLogin'), exact: true }).click()
  await guest.getByText(message('login.loginYourAccount'), { exact: true }).waitFor()

  await guest.getByRole('button', { name: message('theme.toggle'), exact: true }).click()
  await captureVisual(guest, 'mobile-login-theme-menu')
  await guest.getByRole('menuitem', { name: message('theme.dark'), exact: true }).click()
  await guest.locator('html.dark').waitFor({ state: 'attached' })
  // This icon-only button has no accessible name in the current UI.
  await guest.locator('button').filter({ has: guest.locator('svg.lucide-languages') }).click()
  await guest.getByRole('menuitem', { name: 'فارسی', exact: true }).click()
  await guest.getByText(message('login.loginYourAccount', persian), { exact: true }).waitFor()
  await guest.locator('html.dark[lang="fa"][dir="rtl"]').waitFor({ state: 'attached' })
  await guest.reload()
  await guest.getByText(message('login.loginYourAccount', persian), { exact: true }).waitFor()
  await guest.locator('html.dark[lang="fa"][dir="rtl"]').waitFor({ state: 'attached' })
  await captureVisual(guest, 'mobile-login-dark-rtl')
  assertClean(anonymous, 'unauthenticated')

  console.log('WayLane FSD routes, permissions, legacy bookmarks and locale/theme persistence passed against synthetic read-only APIs.')
  }

  if (process.env.WAYLANE_VISUAL_SETTLED) await captureSettledDiagnostics()
  else if (process.env.WAYLANE_VISUAL_HISTORICAL) await captureHistoricalCommonRoutes()
  else if (!process.env.WAYLANE_VISUAL_EXTRA) await runPrimaryRouteParity()
} finally {
  await browser?.close()
  await server.close()
}

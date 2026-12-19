// Run from services/frontend after VITE_BASE_API=/ bun run build.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { preview } from 'vite'

const root = new URL('../build/', import.meta.url)
const files = await readdir(new URL('statics/', root))
const scriptNames = files.filter(name => name.endsWith('.js'))
const managementAssets = scriptNames.filter(name => /^management-approvals-(?:page-)?[\w-]+[.]js$/.test(name))
const editorAssets = scriptNames.filter(name => /^(?:core-editor|editor-command-items)-[\w-]+[.]js$/.test(name))
assert.ok(scriptNames.length && managementAssets.length && editorAssets.length, 'Expected one freshly built production SPA')

const server = await preview({
  configFile: false, build: { outDir: fileURLToPath(root) },
  logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
})
const origin = 'http://127.0.0.1:' + server.httpServer.address().port
const app = path => origin + '/#' + path
const token = 'synthetic-runtime-browser-token'
const owner = { id: 1, username: 'Synthetic owner', status: 'active', role: { id: 1, is_owner: true, permissions: {} } }
const operator = { ...owner, username: 'Synthetic operator', role: { ...owner.role, is_owner: false } }
const locale = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const title = key => locale[key] ?? key.split('.').reduce((value, part) => value?.[part], locale)
let browser

const proposal = {
  proposal_id: '00000000-0000-4000-8000-000000000033', config_id: '00000000-0000-4000-8000-000000000034',
  expected_revision: 7, actor_tag: 'synthetic', review_fingerprint: 'a'.repeat(64), expires_at_unix: 1900000000,
  current: { mode: 'default', seconds: 5 }, proposed: { mode: 'explicit', seconds: 7 }, state: 'pending', applied_revision: null,
}
const approvalPath = '/api/management-approvals/' + proposal.proposal_id

const blazeId = '93b1f024-0e22-4367-8901-d4c2ed44f2bd'
const blazePath = '/api/core-configurations/blazecore/' + blazeId

function blazeResponse(route, serverState, pathname) {
  const request = route.request()
  if (pathname === blazePath + '/editor-document' && request.method() === 'PUT') {
    const body = request.postDataJSON()
    serverState.attempts.push(body)
    if (serverState.document.revision !== body.expected_revision) {
      return route.fulfill({ status: 409, json: { detail: 'Saved configuration changed; reload editor before saving' } })
    }
    serverState.document = { ...serverState.document, revision: body.expected_revision + 1, name: body.name }
    return route.fulfill({ json: serverState.document })
  }
  if (request.method() !== 'GET') return route.abort()
  if (pathname === blazePath) {
    serverState.reads++
    if (serverState.failRead) return route.fulfill({ status: 503, json: { detail: 'Synthetic read outage' } })
    return route.fulfill({ json: serverState.document })
  }
  if (pathname === blazePath + '/inbounds') {
    return route.fulfill({ json: { revision: serverState.document.revision,
      proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [], tls: [] } })
  }
  return route.fulfill({ json: {} })
}

const registrationId = '93b1f024-0e22-4367-8901-d4c2ed44f2bd'
const registrationToken = 'synthetic-only-once-receipt'
const registrationName = 'Synthetic freshly registered node'
const registryPath = '/api/node-registry'

function registrationFixture() {
  const submitted = Promise.withResolvers()
  const respond = Promise.withResolvers()
  return { submitted, respond, postCount: 0, created: false }
}

function registrationResponse(route, registration, path) {
  const method = route.request().method()
  if (method === 'POST' && path === registryPath + '/classic') {
    registration.postCount++
    registration.submitted.resolve()
    return registration.respond.promise.then(() => {
      registration.created = true
      return route.fulfill({ status: 201, json: { node_uuid: registrationId, node_token: registrationToken } })
    })
  }
  if (method !== 'GET') return route.abort()
  if (path === registryPath + '/nodes') return route.fulfill({ json: { nodes: registration.created ? [{
    node_uuid: registrationId, display_name: registrationName, connection_mode: 'classic', status: 'approved',
    capabilities: [], last_seen_at: null, reported_ipv4: null, reported_ipv6: null,
  }] : [] } })
  if (path === registryPath + '/analytics/summary') return route.fulfill({ json: { nodes: [], fresh_wss_nodes: 0 } })
  if (path === registryPath + '/discovery-tokens') return route.fulfill({ json: { invitations: [] } })
  return route.fulfill({ json: {} })
}

async function fixture(admin, { capabilityStatus = 200, failManagementAsset = false, approvalReceipt, blaze, settings, registration, language = 'en' } = {}) {
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
  page.setDefaultTimeout(20000)
  const reads = new Set()
  const assets = new Set()
  const documents = { count: 0 }
  await page.addInitScript(({ sessionToken, locale }) => {
    localStorage.setItem('token', sessionToken)
    localStorage.setItem('i18nextLng', locale)
  }, { sessionToken: token, locale: language })
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.route('**/*', route => {
    const req = route.request()
    const { origin: received, pathname } = new URL(req.url())
    if (received !== origin) return route.abort()
    if (req.resourceType() === 'document') documents.count++
    if (pathname.startsWith('/statics/')) {
      const name = pathname.split('/').at(-1)
      assets.add(name)
      if (failManagementAsset && managementAssets.includes(name)) return route.fulfill({ status: 404 })
    }
    if (pathname === '/api/telemetry/browser' && req.method() === 'POST') return route.fulfill({ status: 204 })
    if (blaze && (pathname === blazePath || pathname.startsWith(blazePath + '/'))) return blazeResponse(route, blaze, pathname)
    if (registration && pathname.startsWith(registryPath + '/')) return registrationResponse(route, registration, pathname)
    if (approvalReceipt && pathname === approvalPath + '/decision' && req.method() === 'POST') {
      approvalReceipt.sent.push(req.postDataJSON())
      approvalReceipt.confirmation = req.headers()['x-waylane-approval']
      return route.abort('failed') // Simulate a lost response after the fixture's single saved revision.
    }
    if (settings && pathname === '/api/settings' && req.method() === 'PUT') {
      const body = req.postDataJSON()
      settings.writes.push(body)
      Object.assign(settings.draft, body.general)
      return route.fulfill({ headers: { 'X-WayLane-Settings-Refresh': 'unconfirmed' }, json: { general: settings.draft } })
    }
    if (!['GET', 'HEAD'].includes(req.method())) return route.abort()
    if (!pathname.startsWith('/api/')) return route.continue()
    reads.add(pathname)
    if (settings && pathname === '/api/settings/general') {
      settings.reads++
      return route.fulfill({ json: settings.draft })
    }
    if (settings && pathname === '/api/settings') {
      return route.fulfill({ status: 503, json: { detail: 'Synthetic optional full read unavailable' } })
    }
    if (pathname === '/api/admin' && req.headers().authorization === 'Bearer ' + token) return route.fulfill({ json: admin })
    if (pathname === '/api/admin') return route.fulfill({ status: 401, json: { detail: 'Synthetic session expired' } })
    if (pathname === '/api/management-capabilities') {
      return route.fulfill({ status: capabilityStatus, json: capabilityStatus === 200
        ? { proposal_review: Boolean(approvalReceipt) } : { detail: 'Synthetic capability unavailable' } })
    }
    if (approvalReceipt && pathname === '/api/management-approvals') return route.fulfill({ json: { items: [proposal] } })
    if (approvalReceipt && pathname === approvalPath) {
      approvalReceipt.checked++
      return route.fulfill({ json: { ...proposal, state: 'applied', applied_revision: proposal.expected_revision + 1 } })
    }
    if (pathname.includes('cores/simple') || pathname.includes('tls-presets')) return route.fulfill({ json: [] })
    return route.fulfill({ json: {} })
  })
  return { page, reads, assets, documents }
}

async function editorIsolation() {
  const { page, assets } = await fixture(owner)
  await page.goto(app('/settings/theme'))
  await page.getByText(title('theme.title'), { exact: true }).first().waitFor()
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog').waitFor()
  assert.deepEqual(editorAssets.filter(name => assets.has(name)), [], 'dashboard/palette fetched editor code')
  await page.keyboard.press('Escape')
  await page.goto(app('/nodes/cores/new?engine=xray'))
  await page.locator('[data-core-engine="xray"]').waitFor()
  await page.keyboard.press('Control+k')
  await page.getByText(title('coreEditor.command.sections') ?? 'Sections', { exact: true }).first().waitFor()
  assert.ok(editorAssets.some(name => assets.has(name)), 'editor route did not load its palette')
  await page.close()
}

async function sessionAndRouteContract() {
  const denied = await fixture(operator)
  await denied.page.goto(app('/nodes/cores/approvals'))
  await denied.page.waitForURL(app('/settings/theme'))
  assert.ok(!denied.reads.has('/api/management-capabilities'), 'owner-only subtree mounted before redirect')
  await denied.page.close()

  const forbidden = await fixture(owner, { capabilityStatus: 403 })
  await forbidden.page.goto(app('/nodes/cores/approvals'))
  await forbidden.page.getByText(title('managementReview.loadError'), { exact: true }).waitFor()
  assert.equal(new URL(forbidden.page.url()).hash, '#/core-configurations/approvals')
  assert.equal(await forbidden.page.evaluate(() => localStorage.getItem('token')), token)
  await forbidden.page.close()

  const expired = await fixture(owner, { capabilityStatus: 401 })
  await expired.page.goto(app('/nodes/cores/approvals'))
  await expired.page.waitForURL(app('/login'))
  assert.equal(await expired.page.evaluate(() => localStorage.getItem('token')), null)
  await expired.page.close()
}

async function lostApprovalReceipt() {
  const receipt = { sent: [], checked: 0 }
  const { page } = await fixture(owner, { approvalReceipt: receipt })
  await page.goto(app('/nodes/cores/approvals'))
  const approve = page.getByRole('button', { name: title('managementReview.approve'), exact: true })
  await approve.click()
  await page.getByText(/Saved in panel.*Revision 8/).waitFor()
  assert.equal(await approve.count(), 0)
  assert.deepEqual(receipt.sent, [{ decision: 'approve', fingerprint: proposal.review_fingerprint }])
  assert.equal(receipt.confirmation, 'confirm')
  assert.equal(receipt.checked, 1)
  await page.close()
}

async function competingBlazeWriters() {
  const blaze = {
    document: { id: blazeId, name: 'Initial synthetic configuration', revision: 6, editor_format: 'json-v1',
      native_summary: { listener_count: 0, names: [] } },
    reads: 0, attempts: [], failRead: false,
  }
  const a = (await fixture(owner, { blaze })).page
  const b = (await fixture(owner, { blaze })).page
  const path = app('/nodes/cores/' + blazeId + '?engine=blazecore')
  const name = page => page.getByRole('textbox', { name: title('coreConfigModal.namePlaceholder'), exact: true })
  const save = page => page.getByRole('button', { name: title('save'), exact: true })
  await a.goto(path)
  await b.goto(path)
  await name(a).fill('Unsaved local draft A')
  await name(b).fill('Saved from independent tab B')
  await save(b).click()
  await b.getByText(title('coreEditor.blaze.documentSaved'), { exact: true }).waitFor()
  await save(a).click()
  const warning = a.getByTestId('blaze-revision-conflict')
  await warning.waitFor()
  assert.equal(await name(a).inputValue(), 'Unsaved local draft A')
  assert.equal(await save(a).isDisabled(), true)
  assert.equal(blaze.document.name, 'Saved from independent tab B')

  const loadLabel = title('coreEditor.blaze.reloadConflict')
  const open = warning.getByRole('button', { name: loadLabel, exact: true })
  const dialog = a.getByRole('alertdialog')
  const load = dialog.getByRole('button', { name: loadLabel, exact: true })
  const cancel = dialog.getByRole('button', { name: title('cancel'), exact: true })
  const readsAfterConflict = blaze.reads
  await open.click()
  await cancel.click()
  assert.equal(blaze.reads, readsAfterConflict, 'cancel should not request or discard the draft')
  blaze.failRead = true
  await open.click()
  await load.click()
  await a.getByText(title('coreEditor.blaze.reloadConflictFailed'), { exact: true }).waitFor()
  await cancel.click()
  assert.equal(await name(a).inputValue(), 'Unsaved local draft A', 'an unsuccessful read must retain the draft')
  assert.equal(await save(a).isDisabled(), true)
  blaze.failRead = false
  await open.click()
  await load.click()
  await warning.waitFor({ state: 'hidden' })
  assert.equal(await name(a).inputValue(), 'Saved from independent tab B')
  assert.deepEqual(blaze.attempts.map(({ expected_revision, name: value }) => [expected_revision, value]), [
    [6, 'Saved from independent tab B'], [6, 'Unsaved local draft A'],
  ])
  assert.equal(blaze.document.revision, 7, 'reading and discarding a draft cannot apply another revision')
  await a.close()
  await b.close()
}

async function savedSettingsWithUnconfirmedRefresh() {
  const draft = { default_method: 'aes-256-gcm', on_hold_timeout_action: 'activate',
    xray_usage_billing_enabled: true, blazecore_usage_billing_enabled: true,
    custom_variables: [{ key: 'SYNTHETIC_GUARD', value: 'retained' }] }
  const settings = { draft, reads: 0, writes: [] }
  const { page, reads } = await fixture(owner, { settings })
  await page.goto(app('/settings/general'))
  await page.getByRole('combobox', { name: title('settings.general.onHoldTimeoutAction.title') }).click()
  await page.getByRole('option', { name: title('settings.general.onHoldTimeoutAction.disable'), exact: true }).click()
  const refetch = page.waitForResponse(response => response.url() === origin + '/api/settings/general' && response.ok())
  await page.getByRole('button', { name: title('save'), exact: true }).click()
  await page.getByText(title('settings.refreshUnconfirmed'), { exact: true }).waitFor()
  await refetch
  assert.ok(settings.reads >= 2)
  assert.deepEqual(settings.writes, [{ general: { on_hold_timeout_action: 'disable' } }])
  assert.equal(draft.default_method, 'aes-256-gcm')
  assert.ok(draft.xray_usage_billing_enabled && draft.blazecore_usage_billing_enabled)
  assert.equal(draft.custom_variables[0].value, 'retained')
  assert.ok(!reads.has('/api/settings'), 'General settings must not depend on the full settings endpoint')
  await page.close()
}

async function openNodeOnboarding(page, classic = true) {
  await page.getByRole('button', { name: title('nodes.addNode'), exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: title('nodes.onboardingTitle'), exact: true })
  await dialog.waitFor()
  if (classic) await dialog.getByRole('button').filter({ hasText: title('nodes.classicModeTitle') }).click()
  return dialog
}

async function delayedNodeRegistration() {
  const registration = registrationFixture()
  const { page } = await fixture(owner, { registration })
  await page.goto(app('/nodes'))
  const dialog = await openNodeOnboarding(page)
  const create = dialog.getByRole('button', { name: title('nodes.createClassic'), exact: true })
  await Promise.all([registration.submitted.promise, create.click()])
  assert.equal(await create.isDisabled(), true)
  assert.equal(await dialog.getByRole('button', { name: title('subscriptionAccess.ui.close'), exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await page.mouse.click(2, 2)
  await dialog.waitFor()
  assert.equal(registration.postCount, 1)
  assert.equal(await dialog.locator('#node-onboarding-token').count(), 0)
  registration.respond.resolve()
  const receipt = dialog.locator('#node-onboarding-token')
  await receipt.waitFor()
  assert.equal(await receipt.inputValue(), registrationToken)
  await dialog.getByText(title('nodes.onboardingNodeId').replace('{{uuid}}', registrationId), { exact: true }).waitFor()
  const discard = page.getByRole('alertdialog', { name: title('nodes.details.discardTokenTitle'), exact: true })
  await page.keyboard.press('Escape')
  await discard.getByRole('button', { name: title('nodes.blazecore.cancel'), exact: true }).click()
  assert.equal(await receipt.inputValue(), registrationToken)
  await page.keyboard.press('Escape')
  await discard.getByRole('button', { name: title('nodes.details.discardToken'), exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  const inventory = page.getByRole('link', { name: registrationName, exact: true })
  await inventory.waitFor()
  assert.equal(await inventory.getAttribute('href'), '#/nodes/registry/' + registrationId)
  const reopened = await openNodeOnboarding(page, false)
  assert.equal(await reopened.getByRole('button').filter({ hasText: title('nodes.discoveryModeTitle') }).getAttribute('aria-pressed'), 'true')
  await reopened.getByRole('button').filter({ hasText: title('nodes.classicModeTitle') }).click()
  assert.equal(await reopened.locator('#node-onboarding-token').count(), 0, 'new dialog must not retain one-time receipts')
  assert.equal(registration.postCount, 1)
  await page.close()
}

async function lateNodeReceiptAfterNavigation() {
  const registration = registrationFixture()
  const { page } = await fixture(owner, { registration })
  await page.goto(app('/nodes/tokens'))
  await page.goto(app('/nodes'))
  const dialog = await openNodeOnboarding(page)
  await Promise.all([registration.submitted.promise, dialog.getByRole('button', { name: title('nodes.createClassic'), exact: true }).click()])
  // Browser history can close a controlled dialog without asking it for permission.
  await page.goBack()
  await page.waitForURL(app('/nodes/tokens'))
  await dialog.waitFor({ state: 'hidden' })
  registration.respond.resolve()
  await page.goto(app('/nodes'))
  await page.getByRole('link', { name: registrationName, exact: true }).waitFor()
  const reopened = await openNodeOnboarding(page)
  assert.equal(await reopened.locator('#node-onboarding-token').count(), 0, 'response belongs to the closed flow, not this new one')
  assert.equal(registration.postCount, 1)
  await page.close()
}


async function localizedOnboardingAndSettings() {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const dictionary = JSON.parse(await readFile(new URL('../public/statics/locales/' + language + '.json', import.meta.url), 'utf8'))
    const text = key => {
      const value = dictionary[key] ?? key.split('.').reduce((entry, part) => entry?.[part], dictionary)
      assert.ok(value, language + ': ' + key)
      return value
    }
    const registration = registrationFixture()
    registration.respond.resolve()
    const { page } = await fixture(owner, { registration, language, settings: {
      draft: { default_method: 'aes-256-gcm', on_hold_timeout_action: 'activate' }, reads: 0, writes: [],
    } })
    await page.goto(app('/settings/general'))
    await page.getByRole('heading', { name: text('settings.general.nodeManagement.title'), exact: true }).waitFor()
    await page.getByText(text('settings.general.nodeManagement.description'), { exact: true }).waitFor()
    await page.getByRole('link', { name: text('settings.general.nodeManagement.openRegistry'), exact: true }).click()
    await page.getByRole('button', { name: text('nodes.addNode'), exact: true }).first().click()
    const dialog = page.getByRole('dialog', { name: text('nodes.onboardingTitle'), exact: true })
    await dialog.getByText(text('nodes.discoveryModeTitle'), { exact: true }).waitFor()
    await dialog.getByText(text('nodes.tokens.discoverySetupHint'), { exact: true }).waitFor()
    await dialog.getByText(text('nodes.classicModeTitle'), { exact: true }).click()
    await dialog.getByRole('button', { name: text('nodes.createClassic'), exact: true }).click()
    await dialog.getByText(text('nodes.onboardingNodeId').replace('{{uuid}}', registrationId), { exact: true }).waitFor()
    await dialog.getByText(text('nodes.tokenOnceWarning'), { exact: true }).waitFor()
    assert.equal(await dialog.locator('#node-onboarding-token').inputValue(), registrationToken)
    assert.equal(registration.postCount, 1)
    await page.close()
  }
}

async function singleChunkRecovery() {
  const { page, documents } = await fixture(owner, { failManagementAsset: true })
  await page.goto(app('/nodes/cores/approvals'))
  await page.getByRole('button', { name: title('errorPage.actions.tryAgain') }).waitFor()
  assert.equal(documents.count, 2, 'missing route chunk must trigger one automatic reload before the local error view')
  assert.match(await page.locator('pre').first().textContent(), /dynamically imported|module script|chunk/i)
  await page.close()
}

try {
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined }).catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  await editorIsolation()
  await sessionAndRouteContract()
  await lostApprovalReceipt()
  await competingBlazeWriters()
  await savedSettingsWithUnconfirmedRefresh()
  await delayedNodeRegistration()
  await lateNodeReceiptAfterNavigation()
  await localizedOnboardingAndSettings()
  await singleChunkRecovery()
  console.log('PASS production SPA: lazy editor, mounted route guard, current-session 401 vs 403, one-shot approval receipt, BlazeCore two-tab conflict, saved settings readback, one-shot node registration, four operator locales, one stale-chunk reload')
} finally {
  await browser?.close()
  await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()))
}

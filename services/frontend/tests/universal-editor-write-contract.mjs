import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { testBlazeRuntimeControls } from './blaze-runtime-controls.mjs'
import { openFixtureServer } from './fsd-visual-parity.mjs'

process.env.VITE_BASE_API = '/'
process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.BASE_URL = '/'

const messages = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const text = key => messages[key] ?? key.split('.').reduce((value, part) => value?.[part], messages) ?? key
const button = (scope, key) => scope.getByRole('button', { name: text(key), exact: true })
const name = scope => scope.getByRole('textbox', { name: text('coreConfigModal.namePlaceholder'), exact: true })
const jsonSwitch = (scope, checked) => scope.getByRole('switch', { name: text('coreEditor.presentation.json'), exact: true, checked })
const mode = (scope, key) => scope.getByLabel(text('coreEditor.presentation.' + key), { exact: true })
const WORKSPACE = '[data-core-engine]'
const owner = { id: 1, username: 'Editor write fixture owner', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
const nodeReader = {
  ...owner,
  id: 2,
  role: { id: 2, name: 'Editor with node read only', is_owner: false, permissions: { cores: { read: true, update: true }, nodes: { read: true } } },
}
const catalog = '/core-configurations'
const xrayPath = '/api/core/17'
const archivedPath = '/api/cores/history/xray/17'
const target = 'cffdb921-0815-4530-901f-cb8ed94515ea'
const assignmentsPath = '/api/node-registry/cores/17/assignments'
const targetAction = '/api/core/17/assignments/' + target + '/apply'
const xrayStatus = targetAction + '/receipt'
const modernId = '93b1f024-0e22-4367-8901-d4c2ed44f2bd'
const blazeRoot = '/api/core-configurations/blazecore'
const blazeNew = blazeRoot + '/new'
const blazeSaved = blazeRoot + '/' + modernId
const syntheticPassword = 'fixture-marker-never-a-real-password'

const revisionAtStart = 9
const archiveRevision = 3
const baseXray = {
  id: 17, type: 'xray', name: 'Published Xray v9', revision: revisionAtStart, created_at: '2026-01-02T00:00:00Z',
  config: { log: { loglevel: 'warning' }, inbounds: [], outbounds: [{ tag: 'current-direct', protocol: 'freedom' }] },
  exclude_inbound_tags: [], fallbacks_inbound_tags: [],
}
const archived = {
  name: 'Archived Xray v3',
  config: {
    log: { loglevel: 'warning' },
    inbounds: [{ tag: 'archive-local-socks', listen: '127.0.0.1', port: 24051, protocol: 'socks', settings: { auth: 'noauth', udp: false } }],
    outbounds: [{ tag: 'archive-direct', protocol: 'freedom' }],
    routing: { domainStrategy: 'AsIs', rules: [{ type: 'field', inboundTag: ['archive-local-socks'], outboundTag: 'archive-direct' }] },
  },
  exclude_inbound_tags: ['archive-local-socks'],
  fallbacks_inbound_tags: [],
}
const targetRow = {
  node_uuid: target, display_name: 'Synthetic Xray assignment target',
  registration_status: 'approved', runtime_status: 'running', generation: 4, applied_generation: 4,
  apply_available: true, outbound_tags: ['archive-direct'], latency_supported: false,
}
const emptyNative = { version: 1, inbounds: {}, outbounds: {}, routing: {} }
const localChange = {
  operation: 'local_proxy_create', kind: 'socks', name: 'draft-local-socks',
  port: 24052, username: 'fixture-only', password: syntheticPassword,
}
const localRow = { name: localChange.name, kind: 'socks', address: '127.0.0.1:24052', has_credentials: true }
const emptyInbounds = { proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [], tls: [], endpoints: [] }
const modernMeta = { id: modernId, name: 'Created modern Blaze fixture', revision: 2, editor_format: 'json-v1', native_summary: { listener_count: 1, names: [localChange.name] } }
const blazeNative = { ...emptyNative, inbounds: { [localChange.name]: { listen: '127.0.0.1:24052', protocol: { type: 'socks' } } } }
const graph = revision => ({ id: modernId, revision, inbounds: [], groups: [], paths: [], policies: [] })
const alpha = 'fixture-policy-alpha'
const beta = 'fixture-policy-beta'
const referencesPolicy = { name: 'fixture-ordered-reference-policy', section: 'routing', count: 2, references: [alpha, beta], used_by: [], target: 'direct' }
const mixedPolicy = { ...referencesPolicy, name: 'fixture-mixed-policy', count: 3 }
const namedRuleSet = name => ({ name, section: 'rule_sets', count: 1, references: [], used_by: [], target: null })
const publicRule = { index: 0, kind: 'domain', count: 1, action: 'block', destination: null, removable: true }
function ruleSetSnapshot(staged = false) {
  const rows = staged ? [{ index: 0, kind: 'reference', reference: beta, count: 0, action: 'allow', destination: null, removable: true }, { ...publicRule, index: 1 }] : [publicRule]
  return { revision: 2, listeners: [
    { name: alpha, scope: 'rule_sets', editable: true, rules: rows, rule_count: rows.length },
    { name: beta, scope: 'rule_sets', editable: true, rules: [], rule_count: 0 },
  ] }
}
const policyGraph = { ...graph(2), policies: [referencesPolicy, mixedPolicy, namedRuleSet(alpha), namedRuleSet(beta)] }

const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
  logLevel: 'error',
})

async function routeEditorWrite(route, modeName, state, record) {
  const { pathname: path, method, body } = record
  if (path === xrayPath + '/editor-document/preview' && method === 'POST') {
    return route.fulfill({ json: { revision: body.expected_revision, document: body.config } })
  }
  if (modeName.startsWith('xray-') && path === xrayPath && method === 'PUT') {
    state.writes.push(record)
    if (modeName === 'xray-conflict') {
      state.xray = { ...baseXray, name: 'Concurrent published Xray v10', revision: 10 }
      return route.fulfill({ status: 409, json: { detail: 'Synthetic stale revision' } })
    }
    state.xray = { ...baseXray, ...body, revision: 10 }
    delete state.xray.expected_revision
    return route.fulfill({ json: state.xray })
  }
  if (['xray-success', 'xray-unknown'].includes(modeName) && path === targetAction && method === 'POST') {
    state.writes.push(record)
    state.operationId = new URLSearchParams(record.search).get('operation_id')
    if (modeName === 'xray-unknown') return route.fulfill({ status: 503, json: { detail: 'Synthetic unresolved acknowledgement' } })
    return route.fulfill({ json: { queued_nodes: 1, status: 'queued', operation_id: state.operationId } })
  }
  if (modeName === 'blaze-create' && path === blazeNew + '/editor-document/preview' && method === 'POST') {
    state.previews.push(record)
    return route.fulfill({ json: { revision: 1, base_document: emptyNative, document: blazeNative,
      inbounds: { ...emptyInbounds, revision: 1, proxies: [localRow] }, routing_graph: graph(1),
      anti_dpi: { revision: 1, sessions: [], masks: [], presets: [] }, native_summary: modernMeta.native_summary,
    } })
  }
  if (modeName === 'blaze-policy' && path === blazeSaved + '/editor-document/preview' && method === 'POST') {
    state.previews.push(record)
    return route.fulfill({ json: { revision: 2, base_document: blazeNative, document: blazeNative,
      inbounds: { ...emptyInbounds, revision: 2, proxies: [localRow] }, routing_graph: policyGraph,
      routing_rules: ruleSetSnapshot(body.rule_changes?.length > 0), native_summary: modernMeta.native_summary,
    } })
  }
  if (modeName === 'blaze-create' && path === blazeNew + '/editor-document' && method === 'POST') {
    state.writes.push(record)
    return route.fulfill({ status: 201, json: modernMeta })
  }
  state.forbidden.push(method + ' ' + path)
  return route.abort()
}

async function routeEditorRead(route, url, user, state) {
  const path = url.pathname
  if (!path.startsWith('/api/')) return route.continue()
  state.reads.push(path)
  if (path === blazeSaved + '/egress-capabilities') {
    return route.fulfill({ status: 503, json: { detail: 'Synthetic capability probe unavailable' } })
  }
  const exact = {
    '/api/admin': user,
    [xrayPath]: state.xray,
    '/api/cores': { total: 1, count: 1, cores: [state.xray] },
    '/api/cores/simple': [state.xray],
    '/api/core-presets/bindings': [],
    [archivedPath]: [{ revision: archiveRevision, created_at: '2026-01-01T10:00:00Z' }],
    [archivedPath + '/' + archiveRevision + '/draft']: archived,
    [assignmentsPath]: { assignments: [state.target] },
    [xrayStatus]: { matched: true, operation_id: state.operationId, saved_revision: state.xray.revision,
      node_uuid: target, ...state.observation },
    [blazeNew]: { id: 'new', name: '', revision: 1, editor_format: 'json-v1', native_summary: { listener_count: 0, names: [] } },
    [blazeSaved]: modernMeta,
    [blazeNew + '/inbounds']: { ...emptyInbounds, revision: 1 },
    [blazeSaved + '/inbounds']: { ...emptyInbounds, revision: 2, proxies: [localRow] },
    [blazeSaved + '/routing-links']: policyGraph,
    [blazeSaved + '/rules']: ruleSetSnapshot(),
    [blazeNew + '/protected-json']: { revision: 1, document: emptyNative, entries: [] },
    [blazeSaved + '/protected-json']: { revision: 2, document: blazeNative, entries: [] },
    [blazeNew + '/preset-bindings']: { revision: 1, targets: [], candidates: [], bindings: [] },
    [blazeSaved + '/preset-bindings']: { revision: 2, targets: [], candidates: [], bindings: [] },
  }
  if (Object.hasOwn(exact, path)) return route.fulfill({ json: exact[path] })
  if (path.startsWith(blazeRoot + '/') || path.startsWith(archivedPath + '/')) {
    return route.fulfill({ status: 404, json: { detail: 'No synthetic document for this path' } })
  }
  return route.fulfill({ json: { items: [], nodes: [], rules: [], count: 0, total: 0 } })
}

async function makePage(browser, origin, modeName, user = owner) {
  const page = await browser.newPage({ viewport: { width: 720, height: 900 }, locale: 'en-US', serviceWorkers: 'block' })
  const state = {
    xray: structuredClone(baseXray), target: { ...targetRow },
    observation: { ...targetRow, source_core_id: 17, action: 'deploy' },
    writes: [], previews: [], reads: [], forbidden: [], errors: [],
  }
  page.setDefaultTimeout(20000)
  page.on('pageerror', error => state.errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'en'))
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    const method = req.method()
    if (method === 'GET' || method === 'HEAD') return routeEditorRead(route, url, user, state)
    return routeEditorWrite(route, modeName, state, { pathname: url.pathname, method, search: url.search, body: req.postDataJSON() })
  })
  return { page, state, editor: page.locator(WORKSPACE), go: path => page.goto(origin + '/#' + path) }
}

function clean({ state }) {
  assert.deepEqual(state.forbidden, [], 'Outside test-only write allowlist')
  assert.deepEqual(state.errors, [], 'Editor page errors')
}

async function chooseShadcnOption(page, trigger, displayName) {
  await trigger.press('Enter')
  await page.getByRole('option', { name: displayName, exact: true }).click()
}

async function restoreXray(fixture) {
  const { page, editor, state, go } = fixture
  await go(catalog + '/17')
  await name(editor).waitFor()
  assert.equal(await name(editor).inputValue(), baseXray.name)
  const history = button(editor, 'coreEditor.presentation.history')
  assert.equal(await editor.getAttribute('data-core-document-revision'), '9')
  await history.click()
  const modal = page.getByRole('dialog')
  await modal.getByRole('button', { name: /^v3 ·/ }).click()
  await modal.getByRole('button', { name: text('coreEditor.presentation.restore') + ' v3', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  assert.ok(state.reads.includes(archivedPath + '/' + archiveRevision + '/draft'))
  assert.deepEqual(state.writes, [], 'History only stages a local draft')
  await jsonSwitch(editor, false).waitFor()
  assert.equal(await name(editor).inputValue(), archived.name)
  await jsonSwitch(editor, false).click()
  await mode(editor, 'preview').click()
  await editor.locator('.ace_editor').waitFor()
  await jsonSwitch(editor, true).click()
  assert.equal(await name(editor).inputValue(), archived.name)
  assert.equal(await editor.locator('#restart-nodes').count(), 0)
}

function checkSavedXrayWrite(state) {
  const [write] = state.writes
  assert.deepEqual([write.method, write.pathname, write.search], ['PUT', xrayPath, '?restart_nodes=false'])
  assert.equal(write.body.expected_revision, revisionAtStart, 'Save is fenced by loaded live revision, not archived revision')
  assert.equal(write.body.name, archived.name)
  assert.equal(write.body.config.inbounds[0].tag, archived.config.inbounds[0].tag)
  assert.equal(write.body.config.outbounds[0].tag, archived.config.outbounds[0].tag)
  assert.equal(write.body.config.routing.rules[0].outboundTag, archived.config.routing.rules[0].outboundTag)
  assert.deepEqual(write.body.exclude_inbound_tags, archived.exclude_inbound_tags)
}

async function testXrayConflict(browser, origin) {
  const fixture = await makePage(browser, origin, 'xray-conflict')
  const { page, editor, state } = fixture
  await restoreXray(fixture)
  const refetched = page.waitForResponse(async response => new URL(response.url()).pathname === xrayPath &&
    response.request().method() === 'GET' && response.ok() && (await response.json()).revision === 10)
  await button(editor, 'save').click()
  await page.getByText(text('coreEditor.session.serverChanged'), { exact: true }).first().waitFor()
  await refetched
  assert.equal(await name(editor).inputValue(), archived.name, '409 cannot overwrite the draft')
  assert.equal(state.writes.length, 1, 'Conflict must not auto-retry or apply')
  checkSavedXrayWrite(state)
  clean(fixture)
  await page.close()
}

const deployButton = (scope, key) => button(scope, 'coreEditor.xrayAssignments.' + key)
const deployNotice = (scope, key, generation = 5) => scope.getByRole('status').filter({
  hasText: text('coreEditor.xrayAssignments.' + key).replace('{{generation}}', String(generation)),
})
const assignedRow = scope => scope.locator('[data-core-assignment-target="' + target + '"]')

async function openAssignments(editor) {
  await editor.getByRole('tab', { name: text('coreEditor.blaze.assignments'), exact: true }).click()
  const row = assignedRow(editor)
  await row.waitFor()
  return row
}

async function observeXray(fixture) {
  const { page, editor, state } = fixture
  const getReceipt = () => page.waitForResponse(response => new URL(response.url()).pathname === xrayStatus &&
    response.request().method() === 'GET')
  const check = deployButton(editor, 'checkStatus')
  const stale = getReceipt()
  await check.click()
  await stale
  await check.waitFor()
  assert.equal(await deployNotice(editor, 'applied').count(), 0, 'Stale running generation is not this deployment')
  assert.equal(state.writes.length, 2, 'Read-back never repeats a deployment')
  state.observation = { ...state.observation, generation: 5, applied_generation: 5 }
  const exact = getReceipt()
  await check.click()
  await exact
  await deployNotice(editor, 'applied').waitFor()
  assert.equal(await check.count(), 0)
  assert.equal(state.reads.filter(path => path === xrayStatus).length, 2)
  assert.equal(state.writes.length, 2)
}

async function testXrayTarget(fixture) {
  const { page, editor, state } = fixture
  const row = await openAssignments(editor)
  const deploy = deployButton(row, 'deploy')
  const dialog = page.getByRole('dialog', { name: text('coreEditor.xrayAssignments.confirmTitle'), exact: true })
  await deploy.click()
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /revision 10.*generation 4.*restart Xray and interrupt sessions/s)
  await button(dialog, 'cancel').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(state.writes.length, 1, 'Closing confirmation must not contact the target')
  await deploy.click()
  await deployButton(dialog, 'confirm').click()
  await deployNotice(editor, 'queued').waitFor()
  assert.equal(await deployNotice(editor, 'applied').count(), 0, 'Queued is not applied')
  assert.equal(await deploy.count(), 0, 'No re-arming an unresolved deployment')
  assert.equal(state.reads.filter(path => path === xrayStatus).length, 0)
  assert.equal(state.writes.length, 2)
  const [, write] = state.writes
  assert.deepEqual([write.method, write.pathname, write.body], ['POST', targetAction, null])
  assert.deepEqual(Object.fromEntries(new URLSearchParams(write.search)), { expected_generation: '4', expected_revision: '10', operation_id: state.operationId })
  await observeXray(fixture)
}

async function testXrayReadOnly(browser, origin) {
  const fixture = await makePage(browser, origin, 'xray-read-only', nodeReader)
  const { page, editor, state, go } = fixture
  await go(catalog + '/17?tab=assignments')
  await assignedRow(editor).waitFor()
  assert.equal(await deployButton(editor, 'deploy').count(), 0)
  assert.equal(await deployButton(editor, 'checkStatus').count(), 0)
  assert.deepEqual(state.writes, [])
  clean(fixture)
  await page.close()
}

async function testXrayUnavailableTarget(browser, origin) {
  const fixture = await makePage(browser, origin, 'xray-unavailable')
  const { page, editor, state, go } = fixture
  state.target.apply_available = false
  await go(catalog + '/17?tab=assignments')
  await assignedRow(editor).getByText(text('coreEditor.xrayAssignments.missingTarget'), { exact: true }).waitFor()
  assert.equal(await deployButton(editor, 'deploy').count(), 0)
  assert.deepEqual(state.writes, [])
  clean(fixture)
  await page.close()
}

async function testXrayTwoTabs(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 720, height: 900 }, locale: 'en-US', serviceWorkers: 'block' })
  try {
    const tabs = await Promise.all([0, 1].map(() => makePage(context, origin, 'xray-success')))
    const submit = tab => deployButton(tab.page.getByRole('dialog'), 'confirm').click()
    await Promise.all(tabs.map(async tab => {
      await tab.go(catalog + '/17?tab=assignments')
      await deployButton(assignedRow(tab.editor), 'deploy').click()
    }))
    await Promise.all(tabs.map(submit))
    await Promise.all(tabs.map(tab => tab.page.getByRole('dialog').waitFor({ state: 'hidden' })))
    assert.equal(tabs.flatMap(tab => tab.state.writes).length, 1, 'Only the exclusive reservation holder may POST')
    const winner = tabs.find(tab => tab.state.writes.length === 1)
    const other = tabs.find(tab => tab !== winner)
    const first = winner.state.operationId
    const key = 'waylane/xray-apply/v1/' + encodeURIComponent(JSON.stringify([owner.id, owner.username])) + '/17/' + target
    const stored = tab => tab.page.evaluate(k => JSON.parse(localStorage.getItem(k))?.operationId, key)
    assert.equal(await stored(other), first, 'The losing tab never overwrites the accepted pointer')
    await deployNotice(other.editor, 'verifying').waitFor()
    winner.state.observation = { ...winner.state.observation, generation: 5, applied_generation: 5 }
    winner.state.target = { ...winner.state.target, generation: 5, applied_generation: 5 }
    await deployButton(winner.editor, 'checkStatus').click()
    await deployNotice(winner.editor, 'applied').waitFor()
    await deployButton(assignedRow(winner.editor), 'deploy').click()
    await submit(winner)
    await deployNotice(winner.editor, 'queued', 6).waitFor()
    const second = winner.state.operationId
    assert.notEqual(first, second, 'Fresh explicit confirmations have immutable independent identities')
    other.state.operationId = first
    other.state.observation = { ...other.state.observation, generation: 5, applied_generation: 5 }
    await deployButton(other.editor, 'checkStatus').click()
    await deployNotice(other.editor, 'applied').waitFor()
    assert.equal(await stored(winner), second, 'A stale terminal observation cannot clear a newer accepted pin')
    assert.deepEqual(tabs.map(tab => tab.state.writes.length).sort(), [0, 2])
    tabs.forEach(clean)
  } finally { await context.close() }
}

async function testXrayStorage(browser, origin) {
  for (const kind of ['corrupt', 'quota', 'no-locks']) {
    const fixture = await makePage(browser, origin, 'xray-unknown')
    const { page, editor, state, go } = fixture
    const scope = 'waylane/xray-apply/v1/' + encodeURIComponent(JSON.stringify([owner.id, owner.username])) + '/17/'
    await page.addInitScript(({ kind, key }) => {
      if (kind === 'corrupt') { localStorage.setItem(key, '{'); return }
      if (kind === 'no-locks') { Object.defineProperty(navigator, 'locks', { value: undefined }); return }
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) {
        if (k === key) throw new DOMException('Full', 'QuotaExceededError')
        return setItem.call(this, k, v)
      }
    }, { kind, key: scope + target })
    await go(catalog + '/17?tab=assignments')
    const row = assignedRow(editor)
    await row.waitFor()
    if (kind !== 'corrupt') {
      await deployButton(row, 'deploy').click()
      await deployButton(page.getByRole('dialog'), 'confirm').click()
    }
    await deployNotice(editor, kind === 'corrupt' ? 'invalidPin' : 'notSent').waitFor()
    assert.equal(await deployButton(row, 'deploy').count(), 0, 'No re-arming an uncertain or unrecordable operation')
    assert.equal(await deployButton(editor, 'checkStatus').count(), 0)
    assert.deepEqual(state.writes, [], 'No deployment without a valid durable intent')
    assert.equal(state.reads.filter(path => path === xrayStatus).length, 0)
    clean(fixture)
    await page.close()
  }
}

async function testXrayUnknown(browser, origin) {
  const fixture = await makePage(browser, origin, 'xray-unknown')
  const { page, editor, state, go } = fixture
  await go(catalog + '/17?tab=assignments')
  const deploy = deployButton(assignedRow(editor), 'deploy')
  await deploy.click()
  const dialog = page.getByRole('dialog', { name: text('coreEditor.xrayAssignments.confirmTitle'), exact: true })
  await deployButton(dialog, 'confirm').click()
  await deployNotice(editor, 'verifying').waitFor()
  await page.reload()
  await deployNotice(editor, 'verifying').waitFor()
  assert.equal(state.writes.length, 1, 'reopening must never resend an ambiguous deployment')
  assert.equal(await deploy.count(), 0)
  assert.equal(await deployNotice(editor, 'applied').count(), 0)
  state.observation = { ...state.observation, operation_id: 'another-attempt', generation: 5, applied_generation: 5 }
  const checked = page.waitForResponse(response => new URL(response.url()).pathname === xrayStatus && response.request().method() === 'GET')
  await deployButton(editor, 'checkStatus').click()
  await checked
  await deployNotice(editor, 'verifying').waitFor()
  assert.equal(await deploy.count(), 0)
  assert.equal(state.writes.length, 1)
  assert.equal(state.writes[0].pathname, targetAction)
  assert.equal(state.reads.filter(path => path === xrayStatus).length, 1)
  state.observation = { matched: false }
  await deployButton(editor, 'checkStatus').click()
  await deployNotice(editor, 'unmatched').waitFor()
  assert.equal(await deploy.count(), 0, 'An absent or pruned ledger can only be checked or reconciled manually')
  assert.equal(state.writes.length, 1)
  assert.equal(state.reads.filter(path => path === xrayStatus).length, 2)
  clean(fixture)
  await page.close()
}

async function testXraySave(browser, origin) {
  const fixture = await makePage(browser, origin, 'xray-success')
  const { page, editor, state } = fixture
  await restoreXray(fixture)
  await button(editor, 'save').click()
  await page.getByText(text('coreConfigModal.editSuccess').replace('{{name}}', archived.name), { exact: true }).waitFor()
  assert.equal(state.writes.length, 1)
  checkSavedXrayWrite(state)
  assert.equal(await editor.getAttribute('data-core-document-revision'), '10')
  await testXrayTarget(fixture)
  clean(fixture)
  await page.close()
}

async function testBlazeCreate(browser, origin) {
  const fixture = await makePage(browser, origin, 'blaze-create')
  const { page, editor, state, go } = fixture
  await go(catalog + '/new?engine=blazecore')
  await name(editor).waitFor()
  await name(editor).fill(modernMeta.name)
  await button(editor, 'coreEditor.blaze.inboundAdd').click()
  await page.getByRole('menuitem', { name: 'SOCKS5', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const port = dialog.getByLabel(text('coreEditor.presentation.port') + ' · 127.0.0.1', { exact: true })
  await dialog.getByLabel(text('coreEditor.blaze.outboundName'), { exact: true }).fill(localChange.name)
  await dialog.getByLabel(text('coreEditor.presentation.username'), { exact: true }).fill(localChange.username)
  await dialog.getByLabel(text('coreEditor.presentation.password'), { exact: true }).fill(syntheticPassword)
  await port.fill('1023')
  assert.equal(await button(dialog, 'coreEditor.blaze.draftStage').isDisabled(), true)
  assert.deepEqual(state.previews, [])
  await port.fill(String(localChange.port))
  await button(dialog, 'coreEditor.blaze.draftStage').click()
  await dialog.waitFor({ state: 'hidden' })
  await editor.getByText(localChange.name, { exact: true }).first().waitFor()
  assert.equal(state.previews.length, 1)
  assert.deepEqual(state.previews[0].body.inbound_changes, [localChange])
  assert.equal(state.previews[0].body.expected_revision, 1)
  assert.deepEqual(state.writes, [], 'Visual preview cannot save or activate a configuration')
  await button(editor, 'create').click()
  await page.waitForURL(url => url.hash.split('?')[0] === '#' + catalog + '/' + modernId)
  assert.equal(state.writes.length, 1)
  assert.deepEqual([state.writes[0].pathname, state.writes[0].method], [blazeNew + '/editor-document', 'POST'])
  assert.equal(state.writes[0].body.expected_revision, 1)
  assert.equal(state.writes[0].body.name, modernMeta.name)
  assert.deepEqual(state.writes[0].body.inbound_changes, [localChange])
  assert.equal(await editor.getByText(syntheticPassword, { exact: true }).count(), 0, 'Write-only metadata stays hidden')
  await editor.getByRole('tab', { name: text('coreEditor.section.outbounds'), exact: true }).click()
  await editor.getByRole('status').filter({ hasText: text('coreEditor.blaze.egressCapabilitiesUnavailable') }).waitFor()
  assert.equal(state.writes.length, 1, 'No fallback mutates a capability-unavailable runtime')
  clean(fixture)
  await page.close()
}

const localizedName = (key, name) => text(key).replace('{{name}}', name)
const referenceMove = (dialog, direction, name) => dialog.getByRole('button', {
  name: localizedName('coreEditor.blaze.policyReferenceMove' + direction, name), exact: true,
})

async function editPolicy(fixture, policy) {
  const { page, editor } = fixture
  const row = editor.getByText(policy, { exact: true }).locator('../..')
  await button(row, 'edit').click()
  const dialog = page.getByRole('dialog', { name: text('coreEditor.blaze.policy_set'), exact: true })
  await dialog.waitFor()
  return dialog
}

async function testBlazePolicyOrder(browser, origin) {
  const fixture = await makePage(browser, origin, 'blaze-policy')
  const { page, editor, state, go } = fixture
  await go(catalog + '/' + modernId + '?tab=routing')
  await editor.getByText(referencesPolicy.name, { exact: true }).waitFor().catch(error => {
    throw new Error('Named policy fixture did not load; reads=' + state.reads.join(',') + '; browser=' + state.errors.join(' | '), { cause: error })
  })
  const dialog = await editPolicy(fixture, referencesPolicy.name)
  const controls = dialog.locator('ol > li')
  assert.match((await controls.allTextContents())[0], new RegExp(alpha))
  assert.equal(await referenceMove(dialog, 'Up', alpha).isDisabled(), true)
  assert.equal(await referenceMove(dialog, 'Down', beta).isDisabled(), true)
  await referenceMove(dialog, 'Up', beta).press('Enter')
  await controls.first().getByRole('button', { name: localizedName('coreEditor.blaze.policyReferenceRemove', beta), exact: true }).waitFor()
  assert.equal(await referenceMove(dialog, 'Down', beta).evaluate(button => document.activeElement === button), true)
  assert.deepEqual(state.previews, [], 'Keyboard reorder is local until explicitly staged')
  assert.deepEqual(state.writes, [])
  await button(dialog, 'coreEditor.blaze.draftStage').click()
  await dialog.waitFor({ state: 'hidden' })
  const policyPatch = state.previews[0].body.entry_changes.find(entry => entry.name === referencesPolicy.name)
  assert.deepEqual(policyPatch.references, [beta, alpha])
  assert.equal(state.previews[0].body.expected_revision, 2)
  assert.deepEqual(state.writes, [], 'Blaze preview cannot change saved or active configuration')

  const mixed = await editPolicy(fixture, mixedPolicy.name)
  assert.equal(await mixed.locator('[data-move-direction]').count(), 0)
  const defaultRoute = mixed.getByRole('combobox')
  assert.equal(await defaultRoute.count(), 1, 'Mixed policy only exposes the default-route selector')
  await chooseShadcnOption(page, defaultRoute, 'REJECT')
  await button(mixed, 'coreEditor.blaze.draftStage').click()
  await mixed.waitFor({ state: 'hidden' })
  const mixedPatch = state.previews.at(-1).body.entry_changes.find(entry => entry.name === mixedPolicy.name)
  assert.equal(Object.hasOwn(mixedPatch, 'references'), false, 'Mixed native rule documents cannot be truncated to their references')
  const inventory = editor.getByRole('group', { name: alpha, exact: true })
  await button(inventory, 'coreEditor.blaze.openRuleSetBody').click()
  const bodyCard = editor.getByRole('region', { name: alpha, exact: true })
  assert.equal(await bodyCard.evaluate(el => document.activeElement === el), true)
  const before = state.previews.length
  await chooseShadcnOption(page, bodyCard.getByRole('combobox', { name: text('coreEditor.blaze.ruleReferencePosition'), exact: true }),
    text('coreEditor.blaze.ruleReferenceBefore') + ' 1')
  assert.equal(state.previews.length, before, 'Choosing placement does not stage or persist a change')
  const sent = page.waitForRequest(req => req.method() === 'POST' && req.url().includes('/editor-document/preview'))
  await chooseShadcnOption(page, bodyCard.getByRole('combobox', { name: text('coreEditor.blaze.ruleReferenceStage'), exact: true }), beta)
  const stagedBody = (await sent).postDataJSON()
  assert.equal(stagedBody.expected_revision, 2)
  assert.deepEqual(stagedBody.rule_changes, [{ operation: 'native_rule_insert_reference', scope: 'rule_sets', name: alpha, index: 0, reference: beta }])
  await bodyCard.getByText('2.', { exact: false }).first().waitFor()
  const afterStage = state.previews.length
  const emptyRow = editor.getByRole('group', { name: beta, exact: true })
  const emptyBody = editor.getByRole('region', { name: beta, exact: true })
  await button(emptyRow, 'coreEditor.blaze.openRuleSetBody').focus()
  await page.keyboard.press('Enter')
  assert.equal(await emptyBody.evaluate(el => document.activeElement === el), true)
  assert.equal(await emptyBody.getByRole('button', { name: text('coreEditor.blaze.nativeRuleAdd'), exact: true }).count(), 1)
  assert.equal(await emptyBody.getByLabel(text('coreEditor.blaze.ruleReferenceStage')).count(), 0, 'No cyclic reference is offered')
  await button(inventory, 'coreEditor.blaze.openRuleSetBody').focus()
  await page.keyboard.press('Enter')
  assert.equal(await bodyCard.evaluate(el => document.activeElement === el), true)
  assert.equal(await bodyCard.getByText('2.', { exact: false }).first().isVisible(), true)
  assert.equal(state.previews.length, afterStage, 'Switching sets preserves a staged change without resubmitting')


  assert.deepEqual(state.writes, [])
  clean(fixture)
  await page.close()
}

async function editJson(fixture, document) {
  const { page, editor } = fixture
  const area = editor.locator('.ace_editor textarea.ace_text-input')
  await area.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(JSON.stringify(document, null, 2))
  await button(editor, 'save').and(page.locator(':enabled')).waitFor()
}

async function testXrayJsonDiagnostics(browser, origin) {
  const x = await makePage(browser, origin, 'xray-json')
  await x.go(catalog + '/17')
  await jsonSwitch(x.editor, false).click()
  const invalid = structuredClone(archived.config)
  invalid.inbounds[0].port = 99999
  await editJson(x, invalid)
  await jsonSwitch(x.editor, true).click()
  await jsonSwitch(x.editor, false).click()
  const diagnostics = x.editor.getByTestId('core-validation-overview')
  await diagnostics.locator('summary').click()
  const jump = button(diagnostics, 'coreEditor.diagnostics.openSection').first()
  await jump.waitFor()
  assert.equal(await jump.isEnabled(), true)
  await editJson(x, archived.config)
  assert.equal(await jump.isDisabled(), true)
  assert.equal(await x.page.getByRole('alertdialog').count(), 0)
  await jsonSwitch(x.editor, true).click()
  await diagnostics.waitFor({ state: 'hidden' })
  await jsonSwitch(x.editor, false).click()
  await x.editor.locator('.ace_editor').getByText(/24051/).first().waitFor()
  assert.equal(x.state.writes.length, 0)
  clean(x)
  await x.page.close()
}

async function testJsonModes(browser, origin) {
  const x = await makePage(browser, origin, 'xray-json')
  await x.go(catalog + '/17')
  await jsonSwitch(x.editor, false).click()
  await editJson(x, archived.config)
  await jsonSwitch(x.editor, true).click()
  await x.editor.getByText('archive-local-socks', { exact: false }).first().waitFor()
  await jsonSwitch(x.editor, false).click()
  await mode(x.editor, 'preview').click()
  await x.editor.locator('.ace_editor').getByText(/archive-local-socks/).first().waitFor()
  assert.equal(x.state.writes.length, 0)
  clean(x)
  await x.page.close()

  const b = await makePage(browser, origin, 'blaze-json')
  await b.page.route('**/editor-document/json', route => {
    const revision = route.request().postDataJSON().expected_revision
    return route.fulfill({ json: { revision, document: revision === 2 ? blazeNative : changed } })
  })
  const changed = structuredClone(blazeNative)
  changed.inbounds[localChange.name].listen = '127.0.0.1:31003'
  const submissions = []
  await b.page.route('**/api/core-configurations/blazecore/*/editor-document/preview', route => {
    submissions.push(route.request().postDataJSON())
    return route.fulfill({ json: { revision: 2, document: changed, native_summary: modernMeta.native_summary } })
  })
  await b.page.route('**/api/core-configurations/blazecore/*/editor-document', route => {
    assert.equal(route.request().method(), 'PUT')
    submissions.push(route.request().postDataJSON())
    return route.fulfill({ json: { ...modernMeta, revision: 3 } })
  })
  await b.go(catalog + '/' + modernId)
  await jsonSwitch(b.editor, false).click()
  await editJson(b, changed)
  await button(b.editor, 'save').click()
  await b.editor.and(b.page.locator('[data-core-document-revision="3"]')).waitFor()
  assert.equal(submissions.length, 2)
  assert.deepEqual(submissions[0], submissions[1])
  assert.equal(submissions[1].expected_revision, 2)
  assert.equal(submissions[1].json_steps[0].native, true)
  assert.deepEqual(submissions[1].json_steps[0].document, changed)
  clean(b)
  await b.page.close()
}

async function testBlazeProtectedJson(browser, origin) {
  const fixture = await makePage(browser, origin, 'blaze-protected', nodeReader)
  const { page, editor } = fixture
  const fields = {
    vision: false, private_key: { $waylane_protected: 'key-slot' },
    protocol: { type: 'vless', user_id: { $waylane_protected: 'user-slot' } },
  }
  const document = { version: 1, inbounds: { edge: { protocol: { type: 'tls', reality_targets: [{ target_index: 0, fields }] } } } }
  const display = structuredClone(document)
  const visible = display.inbounds.edge.protocol.reality_targets[0].fields
  visible.private_key = '••••••'
  visible.protocol.user_id = '••••••'
  visible.vision = true
  const edits = []
  await page.route('**/protected-json', route => route.fulfill({ json: { revision: 2, document } }))
  await page.route('**/editor-document/preview', route => {
    const step = route.request().postDataJSON().json_steps.at(-1)
    edits.push(step)
    return route.fulfill({ json: { revision: 2, document: step.document, native_summary: modernMeta.native_summary } })
  })
  let staleDocument = false
  await page.route('**/editor-document/preview?render=true', route => route.fulfill({
    status: 409, json: { detail: staleDocument ? { code: 'document_revision_conflict' } : 'Preset version changed' },
  }))
  await fixture.go(catalog + '/' + modernId)
  await jsonSwitch(editor, false).click()
  await editJson(fixture, display)
  await mode(editor, 'preview').click()
  await editor.getByText(text('coreEditor.presentation.previewError'), { exact: true }).waitFor()
  const conflict = page.getByTestId('blaze-revision-conflict')
  assert.equal(await conflict.count(), 0)
  assert.equal(edits.length, 1)
  assert.equal(!!edits[0].native, false)
  const staged = edits[0].document.inbounds.edge.protocol.reality_targets[0]
  assert.deepEqual(staged, { target_index: 0, fields: { ...fields, vision: true } })
  await mode(editor, 'source').click()
  visible.vision = false
  await editJson(fixture, display)
  staleDocument = true
  await mode(editor, 'preview').click()
  await conflict.waitFor()
  assert.equal(edits.length, 2)
  assert.equal(await button(editor, 'save').and(page.locator(':enabled')).count(), 0)
  clean(fixture)
  await page.close()
}

async function testBlazeJsonConflict(browser, origin) {
  const a = await makePage(browser, origin, 'blaze-policy')
  const b = await makePage(browser, origin, 'blaze-policy')
  let published = modernMeta
  const path = catalog + '/' + modernId
  await a.page.route('**' + blazeSaved, route => route.fulfill({ json: published }))
  await b.page.route('**' + blazeSaved + '/editor-document', route => {
    const body = route.request().postDataJSON()
    assert.equal(body.expected_revision, 2)
    published = { ...modernMeta, name: body.name, revision: 3 }
    return route.fulfill({ json: published })
  })
  let paused = false
  let release
  const blocked = new Promise(resolve => { release = resolve })
  await a.page.route('**/editor-document/json', async route => {
    const body = route.request().postDataJSON()
    const revision = published.revision
    if (paused) await blocked
    if (body.expected_revision !== revision) return route.fulfill({ status: 409, json: { detail: { code: 'document_revision_conflict' } } })
    return route.fulfill({ json: { revision, document: body.json_steps?.at(-1).document ?? blazeNative } })
  })
  await Promise.all([a.go(path), b.go(path)])
  await jsonSwitch(a.editor, false).click()
  const changed = structuredClone(blazeNative)
  changed.inbounds[localChange.name].listen = '127.0.0.1:31003'
  await editJson(a, changed)
  await jsonSwitch(a.editor, true).click()
  await jsonSwitch(a.editor, false).waitFor()
  assert.equal(a.state.previews[0].body.json_steps[0].native, true)
  paused = true
  const request = a.page.waitForRequest('**/editor-document/json')
  await jsonSwitch(a.editor, false).click()
  await request
  await jsonSwitch(a.editor, true).click()
  await jsonSwitch(a.editor, false).waitFor()
  paused = false
  await name(b.editor).fill('Concurrent revision')
  await button(b.editor, 'save').click()
  await b.page.locator('[data-core-document-revision="3"]').waitFor()
  await jsonSwitch(a.editor, false).click()
  const warning = a.page.getByTestId('blaze-revision-conflict')
  await warning.waitFor()
  release()
  assert.equal(await a.editor.getAttribute('data-core-document-revision'), '2')
  assert.equal(await button(a.editor, 'save').and(a.page.locator(':enabled')).count(), 0)
  const reload = 'coreEditor.blaze.reloadConflict'
  await button(warning, reload).click()
  const confirm = a.page.getByRole('alertdialog')
  await button(confirm, 'cancel').click()
  await confirm.waitFor({ state: 'hidden' })
  assert.equal(await name(a.editor).inputValue(), modernMeta.name)
  await button(warning, reload).click()
  await button(confirm, reload).click()
  await a.page.locator('[data-core-document-revision="3"]').waitFor()
  await warning.waitFor({ state: 'hidden' })
  assert.equal(await name(a.editor).inputValue(), 'Concurrent revision')
  await a.editor.locator('.ace_editor').getByText(/24052/).first().waitFor()
  assert.equal(await button(a.editor, 'save').and(a.page.locator(':enabled')).count(), 0)
  clean(a)
  clean(b)
  await Promise.all([a.page.close(), b.page.close()])
}

let browser
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined }).catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  let executed = 0
  for (const [label, scenario] of [
    ['Xray diagnostics retain JSON', testXrayJsonDiagnostics],
    ['Editable JSON source and separate preview', testJsonModes],
    ['Protected Blaze JSON preview recovery', testBlazeProtectedJson],
    ['Blaze two-tab JSON conflict', testBlazeJsonConflict],
    ['Blaze reload grace and protected certificate inventory', (browser, origin) =>
      testBlazeRuntimeControls(browser, origin, { makePage, clean, modernMeta, blazeSaved, catalog, button, text, blazeNative })],
    ['Xray historical local draft and 409 retention', testXrayConflict],
    ['Xray save distinct from explicit target deployment and queue observation', testXraySave],
    ['Xray read-only node access', testXrayReadOnly],
    ['Xray unavailable assignment target', testXrayUnavailableTarget],
    ['Xray unresolved request only allows a receipt GET', testXrayUnknown],
    ['Xray damaged or unavailable storage prevents deployment', testXrayStorage],
    ['Xray cross-tab exclusivity and stale terminal observation', testXrayTwoTabs],
    ['Blaze visual validation and scoped JSON v1 create', testBlazeCreate],
    ['Blaze keyboard policy-reference order and mixed-policy guard', testBlazePolicyOrder],
  ]) {
    if (process.argv[2] && label !== process.argv[2]) continue
    console.log('RUN', label)
    await scenario(browser, origin)
    console.log('PASS', label)
    executed += 1
  }
  assert.ok(executed > 0, 'Unknown scenario')
  console.log('UNIVERSAL_WRITE_CONTRACT_PASS', executed, 'synthetic browser scenario(s)')
} finally {
  await browser?.close()
  await server.close()
}

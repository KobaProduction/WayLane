/** Real hash routes and editor controls; only two explicitly scoped synthetic saves are allowed. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { captureVisual, openFixtureServer, setupVisualPage } from './fsd-visual-parity.mjs'

process.env.VITE_BASE_API = '/'
process.env.WAYLANE_LOCAL_DEV_API = ''
process.env.BASE_URL = '/'

const catalog = '/core-configurations'
const legacyCatalog = '/nodes/cores'
const blazeId = '93b1f024-0e22-4367-8901-d4c2ed44f2bd'
const unsupportedId = 'b7dd19a8-9d1c-4e27-ba41-44c688862b16'
const untaggedId = '5ad66e3a-6a1e-4e1b-83c9-92d9f9aeb8db'
const nodeId = 'cffdb921-0815-4530-901f-cb8ed94515ea'
const blazeCatalogApi = '/api/core-configurations/blazecore'
const boundedCatalogApi = blazeCatalogApi + '/catalog-page'
const blazeApi = blazeCatalogApi + '/' + blazeId
const sourceNode = { node_uuid: nodeId, status: 'approved', display_name: 'Approved fixture node' }
const pendingNode = { node_uuid: '509df1bd-11aa-4368-bb5c-17bdfa0270d5', status: 'pending', display_name: 'Pending fixture node' }
const xrayApi = '/api/core/17'
const blazeSaveApi = blazeApi + '/editor-document'
const blaze = { id: blazeId, name: 'FSD Blaze fixture', revision: 7, editor_format: 'json-v1',
  created_at: '2026-01-02T00:00:00Z', native_summary: { listener_count: 0, names: [] } }
const xray = {
  id: 17, type: 'xray', revision: 9, name: 'FSD Xray fixture', created_at: '2026-01-01T00:00:00Z',
  config: { log: { loglevel: 'warning' }, inbounds: [], outbounds: [{ tag: 'DIRECT', protocol: 'freedom' }] },
  exclude_inbound_tags: [], fallbacks_inbound_tags: [],
}
const tlsMetadataPath = '/api/tls-presets/metadata'
const tlsMetadata = { id: '448834e7-4321-43b7-97ac-13272420a585', name: 'Synthetic Node TLS metadata', revision: 3 }
const tlsInboundTag = 'fixture-tls-inbound'
const secondXray = {
  ...xray, id: 18, revision: 6, name: 'FSD second fixture',
  config: { ...xray.config, inbounds: [{
    tag: tlsInboundTag, port: 4443, protocol: 'vless', settings: { clients: [], decryption: 'none' },
    streamSettings: { network: 'tcp', security: 'tls', tlsSettings: {
      serverName: 'example.invalid', certificates: [{ certificateFile: '/fixture/cert.pem', keyFile: '/fixture/key.pem' }],
      echSockopt: { forceQuery: 'none' },
    } },
  }] },
}
const savedWg = {
  ...xray, id: 19, type: 'wg', name: 'FSD legacy WireGuard fixture',
  config: { interface_name: 'wg0', private_key: Buffer.alloc(32, 1).toString('base64'),
    listen_port: 51923, address: ['192.0.2.1/24'], peers: [] },
}
const admin = { id: 1, username: 'Editor fixture owner', status: 'active', role: { id: 1, name: 'Owner', is_owner: true, permissions: {} } }
const readOnlyNodes = {
  id: 2, username: 'Editor fixture operator', status: 'active',
  role: { id: 2, name: 'Core editor, node readers only', is_owner: false, permissions: {
    cores: { read: true, update: true }, nodes: { read: true },
  } },
}
const catalogReader = {
  ...readOnlyNodes,
  role: { ...readOnlyNodes.role, permissions: { cores: { read: true } } },
}
const inbounds = { revision: 7, proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [], tls: [] }
const assignments = [{
  node_uuid: nodeId, display_name: 'FSD assigned server', generation: 3,
  source_config_revision: 7, profile_revision: 5, applied_revision: 7, status: 'applied',
  native_generation: 19, last_error: null, rollback_revision: null,
}]
const blockedLegacyTarget = {
  node_uuid: '509df1bd-11aa-4368-bb5c-17bdfa0270d5', display_name: 'Protected historical fixture',
  generation: 2, profile_revision: 3, reason: 'legacyProfile',
}
const targets = [
  { node_uuid: nodeId, display_name: assignments[0].display_name, generation: 3, profile_revision: 5 },
  { node_uuid: '509df1bd-11aa-4368-bb5c-17bdfa0270d5', display_name: 'FSD unassigned server', generation: 2, profile_revision: 0 },
]
const legacyAssignments = [{
  node_uuid: nodeId, display_name: 'FSD Xray assigned server', registration_status: 'approved',
  runtime_status: 'running', generation: 3, applied_generation: 3, outbound_tags: ['direct'], latency_supported: false,
}]
function savedCoreRenames() {
  const documents = new Map([[xrayApi, xray], [blazeApi, blaze]])
  const accepted = []
  function handle(route, url) {
    const request = route.request()
    if (request.method() !== 'PUT') return route.abort()
    const path = url.pathname === xrayApi ? xrayApi : url.pathname === blazeSaveApi ? blazeApi : null
    if (path === null) return route.abort()
    const document = documents.get(path)
    const body = request.postDataJSON()
    if (body.expected_revision !== document.revision) return route.fulfill({ status: 409, json: { detail: 'Synthetic revision changed' } })
    const config = path === xrayApi ? { config: body.config } : {}
    const saved = { ...document, ...config, name: body.name, revision: document.revision + 1 }
    documents.set(path, saved)
    accepted.push({ path: url.pathname, query: url.search, body })
    return route.fulfill({ json: saved })
  }
  return { documents, accepted, handle }
}

const responses = new Map([
  ['/api/cores', { total: 3, count: 3, cores: [xray, secondXray, savedWg] }],
  ['/api/cores/simple', { total: 2, cores: [xray, secondXray] }],
  ['/api/cores/legacy', { total: 1, cores: [{ id: savedWg.id, type: savedWg.type, name: savedWg.name }] }],
  ['/api/core/17', xray],
  ['/api/core/18', secondXray],
  [tlsMetadataPath, [tlsMetadata]],
  ['/api/core/19', savedWg],
  ['/api/node-registry/cores/17/assignments', { assignments: legacyAssignments }],
  ['/api/node-registry/cores/18/assignments', { assignments: [] }],
  ['/api/core-presets/bindings', []],
  ['/api/node-registry/nodes', { nodes: [sourceNode, pendingNode] }],
  [blazeCatalogApi, { items: [blaze] }],
  [boundedCatalogApi, { items: [{ ...blaze, xray_compatible: true }], next_offset: null }],
  [blazeApi, blaze],
  ['/api/core-configurations/blazecore/' + unsupportedId, { id: unsupportedId, name: 'Historical saved configuration', revision: 2, editor_format: 'unsupported' }],
  ['/api/core-configurations/blazecore/' + untaggedId, { id: untaggedId, name: 'Untagged original configuration', revision: 1 }],
  [blazeApi + '/inbounds', inbounds],
  [blazeApi + '/routing-links', { id: blazeId, revision: blaze.revision, inbounds: [], groups: [] }],
  [blazeApi + '/preset-bindings', { revision: 7, targets: [], bindings: [] }],
  [blazeApi + '/protected-json', {
    revision: 7, entries: [], document: { version: 1, inbounds: {}, outbounds: {}, routing: {} },
  }],
  [blazeApi + '/assignments', { items: assignments, count: assignments.length, targets, blocked: [] }],
  ['/api/core-configurations/blazecore/new', {
    id: 'new', name: '', revision: 1, editor_format: 'json-v1', native_summary: { listener_count: 0, names: [], ports: [] },
    created_at: null, updated_at: null,
  }],
  ['/api/core-configurations/blazecore/new/inbounds', { ...inbounds, revision: 1 }],
])

const en = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const label = key => en[key] ?? key.split('.').reduce((value, part) => value?.[part], en) ?? key
const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
  logLevel: 'error',
})
let browser
let stage = 'starting'
try {
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  const appUrl = path => origin + '/#' + path
  browser = await chromium.launch({ executablePath: process.env.WAYLANE_QA_CHROMIUM_BINARY || undefined }).catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })

  async function fixture(user, size, blockedLegacy = false, catalogReply, documentOverrides = new Map(), writeFixture) {
    // Use the real, bundled phone-sized Ace editor; no CDN or remote backend.
    const page = await browser.newPage({ viewport: { width: 720, height: 900 }, locale: 'en-US', serviceWorkers: 'block' })
    await setupVisualPage(page, size ?? 'tablet')
    page.setDefaultTimeout(20000)
    await page.addInitScript(() => localStorage.setItem('i18nextLng', 'en'))
    await page.routeWebSocket('**/*', socket => socket.close())
    const reads = new Set()
    const readCounts = new Map()
    const writes = []
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!['GET', 'HEAD'].includes(request.method())) {
        if (url.pathname.startsWith('/api/')) writes.push(request.method() + ' ' + url.pathname)
        return writeFixture ? writeFixture(route, url) : route.abort()
      }
      if (!url.pathname.startsWith('/api/')) return route.continue()
      reads.add(url.pathname)
      readCounts.set(url.pathname, (readCounts.get(url.pathname) ?? 0) + 1)
      if (url.pathname === '/api/admin') return route.fulfill({ json: user })
      if (url.pathname === boundedCatalogApi && catalogReply) return route.fulfill(catalogReply)
      if (blockedLegacy && url.pathname === blazeApi + '/assignments') {
        return route.fulfill({ json: { items: [], count: 0, targets: [], blocked: [blockedLegacyTarget] } })
      }
      if (documentOverrides.has(url.pathname)) return route.fulfill({ json: documentOverrides.get(url.pathname) })
      if (responses.has(url.pathname)) return route.fulfill({ json: responses.get(url.pathname) })
      if (/^\/api\/core\//.test(url.pathname) || url.pathname.startsWith('/api/core-configurations/blazecore/')) {
        return route.fulfill({ status: 404, json: { detail: 'No synthetic document for this path' } })
      }
      return route.fulfill({ json: { items: [], nodes: [], rules: [], total: 0, count: 0 } })
    })
    return { page, reads, readCounts, writes, errors }
  }

  const button = (scope, key) => scope.getByRole('button', { name: label(key), exact: true })
  const view = (scope, key) => scope.getByLabel(label('coreEditor.presentation.' + key), { exact: true })
  const title = (scope, value) => scope.getByRole('heading', { name: label(value), exact: true })
  const workspace = (page, engine, id) => page.locator(
    '[data-core-engine="' + engine + '"]' + (id === undefined ? '' : '[data-core-document-id="' + id + '"]'),
  )
  const nameInput = scope => scope.getByRole('textbox', { name: label('coreConfigModal.namePlaceholder'), exact: true })
  const goto = async (page, path) => { await page.goto(appUrl(path)) }
  const clean = ({ errors, writes }, allowedWrites = []) => {
    assert.deepEqual(errors, [], stage + ': browser errors')
    assert.deepEqual(writes, allowedWrites, stage + ': no additional API mutations')
  }

  const catalogDateCell = (page, item) => page.locator('[style*="--list-cols-desktop"]')
    .filter({ has: page.getByRole('button', { name: item.name, exact: true }) })
    .locator('time[datetime="' + item.created_at + '"]')

  async function checkSharedTools(page, editor) {
    assert.equal(await page.locator('[data-core-engine]').count(), 1)
    assert.equal(await editor.getByRole('tab', { name: label('coreEditor.section.advanced'), exact: true }).count(), 0)
    await button(editor, 'coreEditor.keyTools').click()
    await page.getByRole('menuitem', { name: label('coreConfigModal.generateShortId'), exact: true }).click()
    const result = page.getByRole('dialog')
    await result.locator('code').waitFor()
    assert.match(await result.locator('code').innerText(), /^[0-9a-f]{16}$/)
    await button(result, 'close').click()
    await result.waitFor({ state: 'hidden' })
    assert.equal(await button(editor, 'save').and(editor.locator(':enabled')).count(), 0)
  }

  async function saveAndReloadName(page, editor, newName, revision) {
    await nameInput(editor).fill(newName)
    await button(editor, 'save').click()
    await editor.and(page.locator('[data-core-document-revision="' + revision + '"]')).waitFor()
    assert.equal(await nameInput(editor).inputValue(), newName)
    await page.reload()
    await editor.and(page.locator('[data-core-document-revision="' + revision + '"]')).waitFor()
    assert.equal(await nameInput(editor).inputValue(), newName)
  }

  stage = 'Blaze catalog refuses old API and oversized pages without eager fallback'
  for (const reply of [
    { status: 404, json: { detail: 'The bounded route is not deployed' } },
    { json: { items: [blaze], count: 1 } },
    { json: { items: Array.from({ length: 51 }, () => blaze), next_offset: null } },
  ]) {
    const mixed = await fixture(admin, undefined, false, reply)
    await goto(mixed.page, catalog + '?engine=blazecore')
    const failure = mixed.page.getByRole('alert').filter({ hasText: label('nodes.infrastructure.configurationLoadError') })
    await button(failure, 'nodes.infrastructure.refresh').waitFor()
    assert.equal(await mixed.page.getByText(blaze.name, { exact: true }).count(), 0)
    assert.ok(mixed.reads.has(boundedCatalogApi) && !mixed.reads.has(blazeCatalogApi))
    clean(mixed)
    await mixed.page.close()
  }
  stage = 'the shared catalog opens, saves and reloads Xray and BlazeCore without touching a Node'
  const rename = savedCoreRenames()
  const bounded = await fixture(admin, undefined, false, undefined, rename.documents, rename.handle)
  const catalogPage = bounded.page
  await catalogPage.setViewportSize({ width: 1152, height: 900 })
  const picker = catalogPage.getByRole('group', { name: label('nodes.infrastructure.catalogEngineNav'), exact: true })
  await goto(catalogPage, catalog)
  await title(catalogPage, 'coreConfigurations.title').waitFor()
  assert.equal(await picker.count(), 0)
  await catalogPage.getByRole('link', { name: blaze.name, exact: true }).waitFor()
  await catalogPage.getByRole('link', { name: xray.name, exact: true }).press('Enter')
  await catalogPage.waitForURL(appUrl(catalog + '/17'))
  const fromXrayList = workspace(catalogPage, 'xray', 17)
  await nameInput(fromXrayList).waitFor()
  assert.equal(await nameInput(fromXrayList).inputValue(), xray.name)
  await checkSharedTools(catalogPage, fromXrayList)
  await button(fromXrayList, 'coreEditor.inbound.add').waitFor()
  await fromXrayList.getByRole('tab', { name: label('coreEditor.section.outbounds'), exact: true }).click()
  await button(fromXrayList, 'coreEditor.outbound.add').click()
  await catalogPage.getByRole('dialog').waitFor()
  await catalogPage.keyboard.press('Escape')
  await catalogPage.getByRole('dialog').waitFor({ state: 'hidden' })
  await fromXrayList.getByRole('tab', { name: label('coreEditor.section.inbounds'), exact: true }).click()
  await button(fromXrayList, 'coreEditor.inbound.add').waitFor()
  assert.equal(await catalogPage.getByRole('dialog').count(), 0)
  const xrayRename = 'Renamed synthetic Xray configuration'
  await saveAndReloadName(catalogPage, fromXrayList, xrayRename, xray.revision + 1)
  await button(fromXrayList, 'back').click()
  await catalogPage.waitForURL(appUrl(catalog))
  await button(catalogPage, 'vpnLibrary.manage').click()
  await catalogPage.getByRole('menuitem', { name: label('vpnLibrary.blazecore'), exact: true }).click()
  await catalogDateCell(catalogPage, blaze).waitFor()
  await button(catalogPage, 'coreConfigurations.capture').click()
  const capture = catalogPage.getByRole('dialog', { name: label('coreConfigurations.capture'), exact: true })
  const nodeChoice = capture.getByRole('combobox', { name: label('coreConfigurations.sourceNode'), exact: true })
  await nodeChoice.press('Enter')
  await catalogPage.getByRole('option', { name: sourceNode.display_name, exact: true }).waitFor()
  assert.equal(await catalogPage.getByRole('option', { name: pendingNode.display_name, exact: true }).count(), 0)
  await catalogPage.getByRole('option', { name: sourceNode.display_name, exact: true }).click()
  await nodeChoice.getByText(sourceNode.display_name, { exact: true }).waitFor()
  await button(capture, 'cancel').click()
  await capture.waitFor({ state: 'hidden' })
  await catalogPage.getByRole('button', { name: blaze.name, exact: true }).click()
  await catalogPage.waitForURL(appUrl(catalog + '/' + blazeId + '?engine=blazecore'))
  const fromBlazeList = workspace(catalogPage, 'blazecore', blazeId)
  await catalogPage.waitForFunction(({ id, value }) =>
    document.querySelector('[data-core-document-id="' + id + '"] input')?.value === value, { id: blazeId, value: blaze.name })
  assert.equal(await nameInput(fromBlazeList).inputValue(), blaze.name)
  await checkSharedTools(catalogPage, fromBlazeList)
  const blazeRename = 'Renamed synthetic BlazeCore configuration'
  await saveAndReloadName(catalogPage, fromBlazeList, blazeRename, blaze.revision + 1)
  await button(fromBlazeList, 'back').click()
  await catalogPage.waitForURL(appUrl(catalog))
  assert.ok(bounded.reads.has(boundedCatalogApi) && !bounded.reads.has(blazeCatalogApi))
  assert.ok(!bounded.reads.has('/api/core/' + blazeId))
  const [xrayWrite, blazeWrite] = rename.accepted
  assert.deepEqual(rename.accepted.map(write => [write.path, write.query, write.body.expected_revision, write.body.name]), [
    [xrayApi, '?restart_nodes=false', xray.revision, xrayRename],
    [blazeSaveApi, '', blaze.revision, blazeRename],
  ])
  assert.equal(xrayWrite.body.type, 'xray')
  assert.ok(xrayWrite.body.config.outbounds.some(outbound => outbound.tag === 'DIRECT' && outbound.protocol === 'freedom'))
  assert.deepEqual(Object.fromEntries(Object.entries(blazeWrite.body)
    .filter(([key]) => key !== 'name' && key !== 'expected_revision')), {
    inbound_changes: [], egress_changes: [], anti_dpi_changes: [], preset_binding_changes: [],
    entry_changes: [], routing_links: [], group_policies: [], dns_changes: [], rule_changes: [],
  })
  clean(bounded, ['PUT ' + xrayApi, 'PUT ' + blazeSaveApi])
  await bounded.page.close()
  stage = 'saved configuration routes reject another document and allow a safe retry'
  const overrides = new Map([
    ['/api/core/17', secondXray],
    [blazeApi, { ...blaze, id: unsupportedId, name: 'Different synthetic Blaze document' }],
  ])
  const scoped = await fixture(admin, undefined, false, undefined, overrides)
  await goto(scoped.page, catalog + '/17?engine=xray')
  await scoped.page.getByRole('alert').filter({ hasText: label('coreEditor.loadFailed') }).waitFor()
  assert.equal(await nameInput(workspace(scoped.page, 'xray', 17)).count(), 0)
  overrides.delete('/api/core/17')
  await button(scoped.page, 'nodes.infrastructure.refresh').click()
  await scoped.page.waitForFunction(({ name, placeholder }) =>
    document.querySelector('input[aria-label="' + placeholder + '"]')?.value === name,
    { name: xray.name, placeholder: label('coreConfigModal.namePlaceholder') })
  await goto(scoped.page, catalog + '/' + blazeId + '?engine=blazecore')
  await scoped.page.getByRole('alert').filter({ hasText: label('coreEditor.blaze.pageLoadError') }).waitFor()
  const scopedBlaze = workspace(scoped.page, 'blazecore', blazeId)
  assert.equal(await nameInput(scopedBlaze).inputValue(), '')
  assert.equal(await nameInput(scopedBlaze).isDisabled(), true)
  assert.ok(!scoped.reads.has(blazeApi + '/inbounds'))
  overrides.delete(blazeApi)
  await button(scoped.page, 'coreEditor.blaze.pageRetry').click()
  await scoped.page.waitForFunction(({ id, name }) =>
    document.querySelector('[data-core-document-id="' + id + '"] input')?.value === name, { id: blazeId, name: blaze.name })
  clean(scoped)
  await scoped.page.close()

  const owner = await fixture(admin)
  const { page, reads } = owner
  stage = 'the old numeric deep link preserves tab and chooses Xray despite a stale active-engine hint'
  await goto(page, legacyCatalog + '/17?engine=blazecore&tab=inbounds')
  await page.waitForURL(appUrl(catalog + '/17?engine=blazecore&tab=inbounds'))
  const x = workspace(page, 'xray', 17)
  await nameInput(x).waitFor()
  assert.equal(await nameInput(x).inputValue(), xray.name)
  await goto(page, catalog + '/17?engine=blazecore')
  await x.waitFor()
  assert.equal(await nameInput(x).inputValue(), xray.name)
  assert.ok(reads.has('/api/core/17'))
  assert.ok(!reads.has('/api/core-configurations/blazecore/17'))
  assert.equal(await x.locator('#restart-nodes').count(), 0)
  assert.equal(await button(x, 'coreEditor.blaze.applyPlan').count(), 0)
  await goto(page, catalog + '/17?tab=assignments')
  await x.locator('[data-core-assignment-target]').filter({ hasText: legacyAssignments[0].display_name }).waitFor()
  assert.ok(reads.has('/api/node-registry/cores/17/assignments'))
  assert.equal(await button(x, 'coreEditor.blaze.applyPlan').count(), 0)
  assert.equal(await x.locator('#restart-nodes').count(), 0)
  await goto(page, catalog + '/17?engine=xray')

  stage = 'Xray visual/JSON and navigation cancellation retain the draft'
  await nameInput(x).fill('Unsaved Xray name')
  await goto(page, catalog + '/17?engine=blazecore')
  await x.waitFor()
  assert.equal(await nameInput(x).inputValue(), 'Unsaved Xray name')
  await view(x, 'json').click()
  await x.locator('.ace_editor').waitFor()
  await view(x, 'form').click()
  assert.equal(await nameInput(x).inputValue(), 'Unsaved Xray name')
  await button(x, 'back').click()
  const leave = page.getByRole('alertdialog')
  await title(leave, 'coreEditor.discardTitle').waitFor()
  await captureVisual(page, 'tablet-xray-discard-dialog')
  await button(leave, 'coreEditor.session.stay').click()
  assert.equal(await nameInput(x).inputValue(), 'Unsaved Xray name')
  await button(x, 'coreEditor.discard').click()
  assert.equal(await nameInput(x).inputValue(), xray.name)
  await goto(page, catalog + '/18')
  const second = workspace(page, 'xray', 18)
  await second.waitFor()
  assert.equal(await nameInput(second).inputValue(), secondXray.name)

  stage = 'Xray TLS editor reads one metadata catalog and keeps native certificates separate'
  assert.equal(owner.readCounts.get(tlsMetadataPath), undefined, 'opening the core alone must not request the TLS catalog')
  await second.getByText(tlsInboundTag, { exact: true }).filter({ visible: true }).first().click()
  const tlsDialog = page.getByRole('dialog', { name: label('coreEditor.inbound.dialogTitleEdit'), exact: true })
  await tlsDialog.getByRole('heading', { name: label('coreEditor.tlsResources.title'), exact: true }).waitFor()
  await tlsDialog.getByText(tlsMetadata.name, { exact: false }).waitFor()
  assert.equal(await tlsDialog.getByPlaceholder('/path/fullchain.pem').inputValue(), '/fixture/cert.pem')
  assert.equal(await tlsDialog.getByPlaceholder('/path/key.pem').inputValue(), '/fixture/key.pem')
  assert.equal(await tlsDialog.getByRole('button', { name: label('coreEditor.inbound.ech.sectionTitle'), exact: true }).count(), 1)
  await button(tlsDialog, 'cancel').click()
  await tlsDialog.waitFor({ state: 'hidden' })
  assert.equal(owner.readCounts.get(tlsMetadataPath), 1)
  clean(owner)

  stage = 'standalone historical WireGuard stays metadata-only even with a mixed old backend'
  await goto(page, legacyCatalog + '?engine=wg')
  await page.waitForURL(appUrl(catalog + '?engine=legacy'))
  await page.getByText(savedWg.name, { exact: true }).waitFor()
  assert.ok(!reads.has('/api/core/19'))
  await goto(page, catalog + '/19?engine=xray')
  await page.getByText(label('coreEditor.session.unsupportedType'), { exact: true }).waitFor()
  assert.equal(await workspace(page, 'wg', 19).count(), 0)
  assert.equal(await workspace(page, 'xray', 19).count(), 0)
  assert.ok(reads.has('/api/core/19'))
  clean(owner)

  async function checkXrayRawShape(tabName, invalidValue, errorKey) {
    const subject = await fixture(admin)
    const { page: rawPage, writes } = subject
    await goto(rawPage, catalog + '/17')
    const editor = workspace(rawPage, 'xray', 17)
    await nameInput(editor).waitFor()
    await view(editor, 'json').click()
    const ace = editor.locator('.ace_editor')
    await ace.waitFor()
    const allTab = label('coreEditor.advanced.tabs.all')
    const rawTabs = editor.getByRole('tablist').filter({ has: rawPage.getByRole('tab', { name: allTab, exact: true }) })
    await rawTabs.getByRole('tab', { name: tabName, exact: true }).click()
    await ace.locator('textarea.ace_text-input').focus()
    await rawPage.keyboard.press('ControlOrMeta+a')
    await rawPage.keyboard.insertText(invalidValue)
    await editor.getByRole('alert').filter({ hasText: label(errorKey) }).waitFor()
    assert.equal((await ace.locator('.ace_line').allTextContents()).join('').trim(), invalidValue)
    assert.equal(await button(editor, 'save').isDisabled(), true)
    assert.equal(await view(editor, 'form').isDisabled(), true, 'An invalid raw draft must not vanish on a mode switch')
    await rawTabs.getByRole('tab', { name: tabName, exact: true, selected: true }).waitFor()
    assert.deepEqual(writes, [])
    clean(subject)
    await rawPage.close()
  }

  stage = 'Xray filtered JSON arrays and complete JSON object reject wrong shapes with no write'
  await checkXrayRawShape(label('coreEditor.section.inbounds'), '{}', 'coreEditor.session.rawArrayRequired')
  await checkXrayRawShape(label('coreEditor.advanced.tabs.all'), '[]', 'coreEditor.session.rawObjectRequired')

  stage = 'Xray local file import is validated, draft-only, and cannot overwrite a draft'
  const freshXray = await fixture(admin)
  await goto(freshXray.page, catalog + '/new?engine=xray')
  const xrayImportWorkspace = workspace(freshXray.page, 'xray')
  await nameInput(xrayImportWorkspace).waitFor()
  await view(xrayImportWorkspace, 'json').click()
  const file = xrayImportWorkspace.locator('input[type="file"]')
  const selectLocalFixture = content => file.setInputFiles({
    name: 'synthetic-editor-import.json', mimeType: 'application/json', buffer: Buffer.from(content),
  })
  const importDraft = button(xrayImportWorkspace, 'coreEditor.xrayFile.importDraft')
  await importDraft.waitFor()
  await selectLocalFixture('[]')
  await xrayImportWorkspace.getByRole('alert').filter({ hasText: label('coreEditor.xrayFile.rejected') }).waitFor()
  assert.equal(await importDraft.isEnabled(), true)
  assert.deepEqual(freshXray.writes, [])
  const importedTag = 'fixture-local-draft-only'
  const importedConfig = {
    inbounds: [{ tag: importedTag, listen: '127.0.0.1', port: 24051, protocol: 'socks', settings: { auth: 'noauth' } }],
    outbounds: [{ tag: 'import-direct', protocol: 'freedom' }],
  }
  await selectLocalFixture(JSON.stringify(importedConfig))
  await xrayImportWorkspace.getByText(importedTag, { exact: false }).first().waitFor()
  await xrayImportWorkspace.locator('button[aria-describedby="xray-import-draft-hint"]:disabled').waitFor({ state: 'attached' })
  await view(xrayImportWorkspace, 'form').click()
  await xrayImportWorkspace.getByText(importedTag, { exact: true }).first().waitFor()
  clean(freshXray)
  await freshXray.page.close()

  stage = 'Blaze legacy URL and protected JSON remain native'
  await goto(page, legacyCatalog + '?engine=blazecore&config=' + blazeId + '&tab=outbounds')
  await page.waitForURL(appUrl(catalog + '/' + blazeId + '?engine=blazecore&tab=outbounds'))
  const b = workspace(page, 'blazecore', blazeId)
  await b.locator('input').first().waitFor()
  await b.getByRole('tab', { name: label('coreEditor.section.routing'), exact: true }).click()
  await button(b, 'coreEditor.blaze.routeManageOutbounds').waitFor()
  assert.equal(owner.readCounts.get(blazeApi + '/routing-links'), 1)
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === blazeApi + '/routing-links'),
    button(b.locator('[aria-controls="blazecore-routing-topology"]').locator('..'), 'coreEditor.blaze.routeReload').click(),
  ])
  assert.equal(owner.readCounts.get(blazeApi + '/routing-links'), 2)
  await goto(page, catalog + '/' + blazeId + '?engine=xray')
  await b.waitFor()
  assert.ok(!reads.has('/api/core/' + blazeId))
  assert.equal(await b.locator('#restart-nodes').count(), 0)
  const protectedPath = blazeApi + '/protected-json'
  const waitsFor = path => page.waitForResponse(response => new URL(response.url()).pathname === path && response.ok())
  await Promise.all([waitsFor(protectedPath), view(b, 'jsonFragments').click()])
  const editor = b.locator('.ace_editor')
  await editor.waitFor()
  await captureVisual(page, 'tablet-blaze-protected-json')
  const protectedReads = owner.readCounts.get(protectedPath)
  const jsonAction = key => page.getByRole('menuitem', { name: label('coreEditor.blaze.' + key), exact: true })
  await button(b, 'coreEditor.blaze.jsonActions').click()
  await jsonAction('nativeInspectMode').waitFor()
  await captureVisual(page, 'tablet-blaze-json-actions-menu')
  await Promise.all([waitsFor(blazeApi + '/preset-bindings'), jsonAction('nativeInspectMode').click()])
  assert.equal(owner.readCounts.get(protectedPath), protectedReads)
  assert.equal(await button(b, 'coreEditor.blaze.nativeSave').count(), 0)
  await nameInput(b).fill('Unsaved rename')
  await button(b, 'coreEditor.blaze.jsonActions').click()
  await jsonAction('nativeAppendMode').click()
  await editor.locator('textarea.ace_text-input').focus()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('{')
  await b.getByRole('alert').filter({ hasText: label('coreEditor.blaze.nativeInvalidJson') }).waitFor()
  assert.equal(await button(b, 'coreEditor.blaze.nativeSave').isDisabled(), true)
  await b.locator('button[aria-label=' + JSON.stringify(label('coreEditor.presentation.form')) + ']:disabled').waitFor({ state: 'attached' })
  const discardDocument = button(b, 'coreEditor.discard')
  assert.equal(await discardDocument.isDisabled(), true)
  await button(b, 'coreEditor.blaze.nativeDiscard').click()
  await discardDocument.click()
  assert.equal(await nameInput(b).inputValue(), blaze.name)
  await view(b, 'form').click()
  await expectVisual(b)

  stage = 'owner sees eligible Blaze assignment actions without sending a mutation'
  await goto(page, catalog + '/' + blazeId + '?engine=blazecore&tab=assignments')
  await b.getByRole('link', { name: assignments[0].display_name, exact: true }).waitFor()
  await b.getByRole('combobox', { name: label('documentNodes.choose'), exact: true }).waitFor()
  await captureVisual(page, 'tablet-blaze-node-assignments')
  clean(owner)
  await page.close()

  async function expectVisual(blazeWorkspace) {
    await blazeWorkspace.getByRole('tab', { name: label('coreEditor.section.inbounds'), selected: true }).waitFor()
  }

  stage = 'assignment visibility does not grant node apply permission'
  const operator = await fixture(readOnlyNodes, 'mobile')
  await goto(operator.page, catalog + '/' + blazeId + '?engine=blazecore&tab=assignments')
  const assigned = workspace(operator.page, 'blazecore', blazeId)
  await assigned.getByRole('link', { name: assignments[0].display_name, exact: true }).waitFor()
  await assigned.getByText('BlazeCore', { exact: true }).first().waitFor()
  assert.ok(operator.reads.has(blazeApi + '/assignments'))
  assert.equal(await button(assigned, 'coreEditor.blaze.applyPlan').count(), 0)
  const applyRevision = label('coreEditor.blaze.applyRevision').replace(/{{\s*revision\s*}}/g, '7')
  assert.equal(await assigned.getByRole('button', { name: applyRevision, exact: true }).count(), 0)
  assert.equal(await assigned.getByRole('combobox', { name: label('documentNodes.choose') }).count(), 0)
  assert.equal(await assigned.locator('#restart-nodes').count(), 0)
  await captureVisual(operator.page, 'mobile-blaze-readonly-assignments')
  clean(operator)
  await operator.page.close()

  stage = 'read-only numeric route guard, invalid new WireGuard route'
  const reader = await fixture(catalogReader)
  await goto(reader.page, catalog + '/17')
  await reader.page.waitForURL(appUrl(catalog))
  assert.equal(await workspace(reader.page, 'xray', 17).count(), 0)
  clean(reader)
  await reader.page.close()

  stage = 'a protected legacy profile is visible only as a blocked modern target'
  const blocked = await fixture(admin, 'tablet', true)
  await goto(blocked.page, catalog + '/' + blazeId + '?engine=blazecore&tab=assignments')
  const blockedWorkspace = workspace(blocked.page, 'blazecore', blazeId)
  const reasonKey = 'coreEditor.blaze.legacyProfile'
  const reason = label(reasonKey)
  assert.notEqual(reason, reasonKey, 'Known legacy profile status needs a translated explanation')
  await blockedWorkspace.getByText(blockedLegacyTarget.display_name, { exact: true }).waitFor()
  await blockedWorkspace.getByText(reason, { exact: true }).waitFor()
  assert.equal(await button(blockedWorkspace, 'coreEditor.blaze.applyPlan').count(), 0)
  assert.equal(await blockedWorkspace.getByRole('combobox', { name: label('documentNodes.choose') }).count(), 0)
  clean(blocked)
  await blocked.page.close()

  stage = 'legacy or missing format is read-only and cannot enter or write a modern document'
  for (const id of [unsupportedId, untaggedId]) {
    const historical = await fixture(admin)
    const { page: legacyPage } = historical
    const base = '/api/core-configurations/blazecore/' + id
    await goto(legacyPage, catalog + '/' + id + '?engine=blazecore&tab=assignments')
    const rejected = legacyPage.getByTestId('blaze-unsupported-document')
    await rejected.waitFor()
    assert.equal(await rejected.getAttribute('role'), 'alert')
    await rejected.getByText('This BlazeCore configuration is not available in JSON v1. No changes were made.', { exact: true }).waitFor()
    assert.equal(await button(legacyPage, 'coreEditor.blaze.applyPlan').count(), 0)
    assert.equal(await legacyPage.locator('.ace_editor').count(), 0)
    assert.ok(historical.reads.has(base), 'Verify the stored format, not a local route assumption')
    assert.deepEqual([...historical.reads].filter(path => path.startsWith(base + '/')), [], 'No projection, protected editor or assignment reads on historical data')
    clean(historical)
    await legacyPage.close()
  }

  const newOwner = await fixture(admin)
  await goto(newOwner.page, catalog + '/new?engine=wg')
  await newOwner.page.waitForURL(appUrl(catalog + '?engine=legacy'))
  assert.equal(await workspace(newOwner.page, 'wg').count(), 0)
  await goto(newOwner.page, catalog + '/new?kind=wg')
  await newOwner.page.waitForURL(appUrl(catalog + '?engine=legacy'))
  assert.equal(await workspace(newOwner.page, 'wg').count(), 0)
  await goto(newOwner.page, catalog + '/new?engine=xray')
  const newXray = workspace(newOwner.page, 'xray')
  await nameInput(newXray).waitFor()
  assert.equal(await newXray.getAttribute('data-core-document-id'), null)
  stage = 'new Blaze draft uses the synthetic revision-one Backend seed only'
  const newApi = '/api/core-configurations/blazecore/new'
  await Promise.all([
    newOwner.page.waitForResponse(response => new URL(response.url()).pathname === newApi + '/inbounds' && response.ok()),
    goto(newOwner.page, catalog + '/new'),
  ])
  const newBlaze = workspace(newOwner.page, 'blazecore')
  await nameInput(newBlaze).waitFor()
  assert.equal(await nameInput(newBlaze).inputValue(), '')
  assert.equal(await newBlaze.getAttribute('data-core-document-id'), null)
  assert.ok(newOwner.reads.has(newApi))
  assert.equal(await newBlaze.getByRole('tab', { name: label('coreEditor.blaze.assignments'), exact: true }).count(), 0)
  assert.deepEqual([...newOwner.reads].filter(path =>
    /^\/api\/core\/\d+$/.test(path) || /^\/api\/core-configurations\/blazecore\/[0-9a-f]{8}-/i.test(path)), [])
  assert.ok(!newOwner.reads.has(newApi + '/assignments'))
  clean(newOwner)
  console.log('WayLane Universal Editor routes, Xray and BlazeCore revision-checked saves, drafts, protected JSON, and assignment permissions passed with synthetic APIs.')
} catch (error) {
  throw new Error('Universal Editor parity failed: ' + stage, { cause: error })
} finally {
  await browser?.close()
  await server.close()
}

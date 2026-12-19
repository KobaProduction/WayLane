// Run against the production bundle: WAYLANE_VISUAL_BUILD=build node tests/template-draft-ux.mjs
// All API reads and the two expected client-template PUTs use an in-memory fixture.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const clientRoute = '/templates/client'
const subscriptionRoute = '/templates/subscriptions'
const synthetic = {
  id: 17, name: 'Synthetic client draft', template_type: 'user_agent', content: '{"list":[]}',
  is_default: false, is_system: false,
}
const subscription = {
  id: 19, name: 'Synthetic subscription draft', status: 'active', data_limit: 0, group_ids: [],
  is_disabled: false, reset_usages: false,
}
const role = { id: 1, name: 'Owner', is_owner: true, permissions: {} }
const owner = { id: 1, username: 'template-ux-fixture', role, status: 'active' }
const reader = { id: 2, username: 'read-only-fixture', role: { ...role, is_owner: false, permissions: { client_templates: { read: true } } }, status: 'active' }
const empty = { count: 0, total: 0, groups: [], templates: [], items: [] }

async function fixture(browser, origin, { language, view, admin = owner }) {
  const page = await browser.newPage({ locale: language, serviceWorkers: 'block',
    viewport: language === 'fa' ? { width: 390, height: 844 } : { width: 1400, height: 900 } })
  page.setDefaultTimeout(20000)
  const labels = JSON.parse(await readFile(new URL('../public/statics/locales/' + language + '.json', import.meta.url), 'utf8'))
  await page.addInitScript(({ language, view }) => {
    localStorage.setItem('i18nextLng', language)
    localStorage.setItem('view-mode:client-templates', view)
    localStorage.setItem('view-mode:templates', 'list')
  }, { language, view })
  await page.routeWebSocket('**/*', socket => socket.close())
  const errors = []
  const writes = []
  let current = synthetic
  let nextSave
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (['GET', 'HEAD'].includes(request.method())) {
      const byPath = {
        '/api/admin': admin,
        '/api/client_templates': { count: 1, templates: [current] },
        '/api/subscription_templates': [subscription],
      }
      return route.fulfill({ json: byPath[url.pathname] ?? empty, headers: { etag: '"template-fixture"' } })
    }
    const save = nextSave
    nextSave = undefined
    writes.push({ path: url.pathname, method: request.method(), data: request.postDataJSON() })
    if (!save || request.method() !== 'PUT' || url.pathname !== '/api/client_template/17') return route.abort()
    save.started.resolve()
    if (await save.result.promise === 'failure') return route.fulfill({ status: 409, json: { detail: 'Synthetic save conflict' } })
    current = { ...current, ...request.postDataJSON() }
    return route.fulfill({ json: current })
  })
  return {
    page, labels, writes, errors,
    url: path => origin + '/#' + path,
    holdNextSave() {
      nextSave = { started: Promise.withResolvers(), result: Promise.withResolvers() }
      return nextSave
    },
  }
}

function elements(f) {
  const { page, labels } = f
  const edit = page.getByRole('dialog', { name: labels.clientTemplates.editTemplate, exact: true })
  const alert = page.getByRole('alertdialog')
  const name = edit.getByRole('textbox', { name: labels.name, exact: true })
  const title = page.getByRole('button', { name: synthetic.name, exact: true })
  return { alert, edit, name, title }
}

async function startClient(f) {
  const { page, labels } = f
  await page.goto(f.url(subscriptionRoute), { waitUntil: 'domcontentloaded' })
  const tabs = page.getByRole('navigation', { name: labels.navigationUX.workspaceSections, exact: true })
  await tabs.getByRole('link', { name: labels['templates.clientTemplates'], exact: true }).click()
  await page.waitForURL(f.url(clientRoute))
  const { edit, name, title } = elements(f)
  const create = page.getByRole('button', { name: labels.clientTemplates.addTemplate, exact: true })
  await create.waitFor()
  assert.equal(await create.count(), 1)
  await title.focus()
  await title.press('Enter')
  await edit.waitFor()
  await name.evaluate(input => { if (input !== document.activeElement) throw new Error('Name was not focused on opening') })
}

async function clientDiscardAndHistory(f) {
  const { page, labels, writes } = f
  const { edit, alert, title, name } = elements(f)
  await page.keyboard.press('Escape')
  await edit.waitFor({ state: 'hidden' })
  await title.evaluate(button => { if (button !== document.activeElement) throw new Error('Focus did not return to template title') })
  await title.press('Enter')
  await name.fill('Keep this edited name')
  // An actual overlay pointer event, not a forced click on the hidden route.
  await page.mouse.click(10, 10)
  await alert.getByText(labels.draftExit.discardTitle, { exact: true }).waitFor()
  await alert.getByRole('button', { name: labels.draftExit.stay }).click()
  await alert.waitFor({ state: 'hidden' })
  assert.equal(await name.inputValue(), 'Keep this edited name')
  await page.evaluate(() => history.back())
  await alert.getByText(labels.draftExit.discardTitle, { exact: true }).waitFor()
  await alert.getByRole('button', { name: labels.draftExit.stay }).click()
  await page.waitForURL(f.url(clientRoute))
  assert.equal(await name.inputValue(), 'Keep this edited name')
  await page.keyboard.press('Escape')
  await alert.getByRole('button', { name: labels.draftExit.discard }).click()
  await edit.waitFor({ state: 'hidden' })
  await title.press('Enter')
  assert.equal(await name.inputValue(), synthetic.name)
  await name.fill('Discard on route change')
  await page.evaluate(() => history.back())
  await alert.getByRole('button', { name: labels.draftExit.discard }).click()
  await page.waitForURL(f.url(subscriptionRoute))
  assert.deepEqual(writes, [])
}

async function clientSaveAndFailure(f) {
  await startClient(f)
  const { page, labels } = f
  const { edit, alert, name } = elements(f)
  const modify = edit.getByRole('button', { name: labels.modify, exact: true })
  const clientName = 'Save the pending template'
  await name.fill(clientName)
  const pending = f.holdNextSave()
  const firstWrite = page.waitForRequest(request => request.method() === 'PUT')
  await modify.click()
  await firstWrite
  await pending.started.promise
  assert.equal(await name.isDisabled(), true)
  await page.keyboard.press('Escape')
  await page.mouse.click(10, 10)
  assert.equal(await edit.isVisible(), true)
  assert.equal(await alert.isVisible(), false)
  assert.equal(f.writes.length, 1)
  pending.result.resolve('failure')
  await modify.waitFor()
  assert.equal(await name.inputValue(), clientName)
  const retry = f.holdNextSave()
  const retriedWrite = page.waitForRequest(request => request.method() === 'PUT')
  await modify.click()
  await retriedWrite
  await retry.started.promise
  retry.result.resolve('success')
  await edit.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: clientName, exact: true }).waitFor()
  assert.deepEqual(f.writes.map(write => [write.path, write.method, write.data.name]),
    [['/api/client_template/17', 'PUT', clientName], ['/api/client_template/17', 'PUT', clientName]])
}

async function rtlSmallScreen(f) {
  const { page, labels, writes } = f
  await page.goto(f.url(clientRoute), { waitUntil: 'domcontentloaded' })
  const expand = page.getByRole('button', { name: labels.listControls.expand, exact: true })
  await expand.waitFor()
  assert.equal(await expand.getAttribute('aria-expanded'), 'false')
  await expand.focus()
  await expand.press('Enter')
  assert.equal(await page.getByRole('button', { name: labels.listControls.collapse, exact: true }).getAttribute('aria-expanded'), 'true')
  await page.getByLabel(labels.gridView, { exact: true }).click()
  const { alert, edit, name, title } = elements(f)
  await title.focus()
  await title.press('Enter')
  await name.fill('RTL draft')
  await edit.locator('.ace_editor textarea.ace_text-input').focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('{"list":["rtlOnlyDraft"]}')
  await edit.locator('.ace_line').filter({ hasText: 'rtlOnlyDraft' }).first().waitFor()
  await name.focus()
  await page.keyboard.press('Escape')
  await alert.getByRole('button', { name: labels.draftExit.stay }).click()
  assert.equal(await name.inputValue(), 'RTL draft')
  await edit.locator('.ace_line').filter({ hasText: 'rtlOnlyDraft' }).first().waitFor()
  await edit.getByRole('button', { name: labels.cancel, exact: true }).click()
  await alert.getByRole('button', { name: labels.draftExit.discard }).click()
  await edit.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl')
  assert.deepEqual(writes, [])
}

async function verifySubscriptionForm(f) {
  const { page, labels, writes } = f
  await page.goto(f.url(subscriptionRoute), { waitUntil: 'domcontentloaded' })
  const title = page.getByRole('button', { name: subscription.name, exact: true })
  await title.focus()
  await title.press('Enter')
  const edit = page.getByRole('dialog')
  const name = edit.getByRole('textbox', { name: labels.templates.name, exact: true })
  assert.equal(await name.inputValue(), subscription.name)
  await name.fill('Pending subscription template')
  await page.keyboard.press('Escape')
  const alert = page.getByRole('alertdialog')
  await alert.getByRole('button', { name: labels.draftExit.stay }).click()
  assert.equal(await name.inputValue(), 'Pending subscription template')
  await page.keyboard.press('Escape')
  await alert.getByRole('button', { name: labels.draftExit.discard }).click()
  await edit.waitFor({ state: 'hidden' })
  assert.deepEqual(writes, [])
}

async function verifyReader(f) {
  const { page, labels, writes } = f
  await page.goto(f.url(clientRoute), { waitUntil: 'domcontentloaded' })
  await page.getByText(synthetic.name, { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: synthetic.name, exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: labels.clientTemplates.addTemplate, exact: true }).count(), 0)
  assert.deepEqual(writes, [])
}

const server = await openFixtureServer({
  server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null },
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
  const run = async (label, check, options = {}) => {
    const f = await fixture(browser, origin, { language: 'en', view: 'list', ...options })
    await check(f)
    assert.deepEqual(f.errors, [])
    await f.page.close()
    console.log('PASS ' + label)
  }
  await run('client template keyboard, overlay, confirmation, history, focus', async f => {
    await startClient(f)
    await clientDiscardAndHistory(f)
  })
  await run('client template pending, failed and successful save', clientSaveAndFailure)
  await run('mobile RTL list and card accessible actions', rtlSmallScreen, { language: 'fa' })
  await run('subscription template keyboard and dirty state', verifySubscriptionForm)
  await run('reader has no editing/creation affordance', verifyReader, { admin: reader })
} finally {
  await browser?.close()
  await server.close()
}

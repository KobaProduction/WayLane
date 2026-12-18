// Run on a production build: WAYLANE_VISUAL_BUILD=build node tests/role-editor-ux.mjs
// Origin-local synthetic API only; no real records, admin tokens, or network writes.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const custom = { id: 11, name: 'Synthetic operator', is_owner: false, permissions: {}, access: { allowed_group_ids: [7], allowed_template_ids: [23] } }
const ownerRole = { id: 1, name: 'owner-fixture', is_owner: true, permissions: {} }
const owner = { id: 1, username: 'operator-ux-fixture', status: 'active', role: ownerRole }
const nav = '/admin-roles'
const other = '/settings/theme'
const group = { id: 7, name: 'Synthetic group' }
const template = { id: 23, name: 'Synthetic allowed template' }

async function fixture(browser, origin, { language = 'en', view = 'list', failGroups = false } = {}) {
  const page = await browser.newPage({ locale: language, serviceWorkers: 'block',
    viewport: language === 'fa' ? { width: 390, height: 844 } : { width: 1400, height: 900 } })
  page.setDefaultTimeout(20000)
  const labels = JSON.parse(await readFile(new URL('../public/statics/locales/' + language + '.json', import.meta.url), 'utf8'))
  await page.addInitScript(({ language, view }) => {
    localStorage.setItem('i18nextLng', language)
    localStorage.setItem('view-mode:admin-roles', view)
  }, { language, view })
  await page.routeWebSocket('**/*', socket => socket.close())
  const errors = []
  const writes = []
  let current = custom
  let nextSave
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const { pathname, origin: destination } = new URL(request.url())
    if (destination !== origin) return route.abort()
    if (!pathname.startsWith('/api/')) return route.continue()
    if (['GET', 'HEAD'].includes(request.method())) {
      if (pathname === '/api/groups' && failGroups) return route.fulfill({ status: 503, json: { detail: 'Synthetic group directory unavailable' } })
      const data = {
        '/api/admin': owner, '/api/admin-roles': { total: 2, roles: [current, ownerRole] },
        '/api/admin-roles/simple': { roles: [current, ownerRole] },
        '/api/groups': { groups: [group], total: 1 },
        '/api/subscription_templates/simple': { templates: [template], total: 1 },
      }
      return route.fulfill({ json: data[pathname] ?? {}, headers: { etag: '"role-ux-fixture"' } })
    }
    const save = nextSave
    nextSave = undefined
    const data = request.postDataJSON()
    writes.push({ path: pathname, method: request.method(), data })
    if (!save || request.method() !== 'PUT' || pathname !== '/api/admin-role/11') return route.abort()
    save.started.resolve()
    if (await save.result.promise === 'failure') return route.fulfill({ status: 409, json: { detail: 'Synthetic role conflict' } })
    current = { ...current, ...data }
    return route.fulfill({ json: current })
  })
  return {
    page, labels, writes, errors,
    url: route => origin + '/#' + route,
    permitGroupReads: () => { failGroups = false },
    holdNextSave() {
      nextSave = { started: Promise.withResolvers(), result: Promise.withResolvers() }
      return nextSave
    },
  }
}

function ui(f) {
  const { page, labels } = f
  const edit = page.getByRole('dialog', { name: labels.adminRoles.editRole, exact: true })
  const title = page.getByRole('button', { name: custom.name, exact: true })
  const name = edit.getByRole('textbox', { name: labels.name, exact: true })
  return { edit, title, name, confirm: page.getByRole('alertdialog') }
}

async function focusIs(locator) {
  // FocusScope restores on close after the dialog's DOM/transition is removed.
  await locator.waitFor()
  await locator.page().waitForFunction(element => document.activeElement === element, await locator.elementHandle())
}

async function openByTitle(f) {
  const { edit, title, name } = ui(f)
  await title.focus()
  await title.press('Enter')
  await edit.waitFor()
  await focusIs(name)
}

async function keyboardAndHistory(f) {
  const { page, labels, writes } = f
  const { edit, title, name, confirm } = ui(f)
  await page.goto(f.url(other), { waitUntil: 'domcontentloaded' })
  await page.getByRole('link', { name: labels.adminRoles.title, exact: true }).click()
  await openByTitle(f)
  await page.keyboard.press('Escape')
  await edit.waitFor({ state: 'hidden' })
  await focusIs(title)
  const menuName = labels.adminRoles.roleActions.replace('{{name}}', custom.name)
  const menu = page.getByRole('button', { name: menuName, exact: true })
  await menu.focus()
  await menu.press('Enter')
  await page.getByRole('menuitem', { name: labels.edit, exact: true }).click()
  await focusIs(name)
  await page.keyboard.press('Escape')
  await edit.waitFor({ state: 'hidden' })
  await focusIs(menu)
  await openByTitle(f)
  await name.fill('Keep local role edit')
  await page.mouse.click(10, 10)
  await confirm.getByText(labels.adminRoles.leave.discardTitle, { exact: true }).waitFor()
  await confirm.getByRole('button', { name: labels.draftExit.stay }).click()
  assert.equal(await name.inputValue(), 'Keep local role edit')
  await page.evaluate(() => history.back())
  await confirm.getByRole('button', { name: labels.draftExit.stay }).click()
  await page.waitForURL(f.url(nav))
  assert.equal(await name.inputValue(), 'Keep local role edit')
  await page.evaluate(() => history.back())
  await confirm.getByRole('button', { name: labels.draftExit.discard }).click()
  await page.waitForURL(f.url(other))
  assert.deepEqual(writes, [])
}

async function queryFailureAndSave(f) {
  const { page, labels, writes } = f
  const { edit, name, confirm } = ui(f)
  await page.goto(f.url(nav), { waitUntil: 'domcontentloaded' })
  await openByTitle(f)
  await name.fill('Synthetic role update')
  await edit.getByRole('button', { name: labels.adminRoles.access, exact: true }).click()
  const retry = edit.getByRole('button', { name: labels.catalogFeedback.retry, exact: true })
  await retry.waitFor()
  await edit.getByText('#7', { exact: true }).waitFor()
  assert.equal(await edit.getByRole('button', { name: labels.adminRoles.allowedGroups, exact: true }).count(), 0)
  await edit.getByRole('button', { name: labels.adminRoles.allowedTemplates, exact: true }).waitFor()
  f.permitGroupReads()
  await retry.focus()
  await retry.press('Enter')
  const groupButton = edit.getByRole('button', { name: labels.adminRoles.allowedGroups, exact: true })
  await groupButton.waitFor()
  assert.equal(await name.inputValue(), 'Synthetic role update')
  const remove = edit.getByRole('button', { name: labels.adminRoles.removeAccessOption.replace('{{name}}', group.name), exact: true })
  await remove.focus()
  await remove.press('Enter')
  await remove.waitFor({ state: 'hidden' })
  await groupButton.click()
  const choice = page.getByRole('button', { name: group.name, exact: true })
  assert.equal(await choice.getAttribute('aria-pressed'), 'false')
  await choice.focus()
  await choice.press('Enter')
  assert.equal(await choice.getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  await choice.waitFor({ state: 'hidden' })
  const modify = edit.getByRole('button', { name: labels.modify, exact: true })
  await SAVE(f, modify, 'failure', async () => {
    assert.equal(await name.isDisabled(), true)
    await page.keyboard.press('Escape')
    await page.mouse.click(10, 10)
    assert.equal(await edit.isVisible(), true)
    assert.equal(await confirm.isVisible(), false)
  })
  await modify.waitFor()
  assert.equal(await name.inputValue(), 'Synthetic role update')
  await remove.waitFor()
  await SAVE(f, modify, 'success')
  await edit.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Synthetic role update', exact: true }).waitFor()
  assert.equal(writes.length, 2)
  for (const request of writes) {
    assert.deepEqual([request.method, request.path, request.data.name], ['PUT', '/api/admin-role/11', 'Synthetic role update'])
    assert.deepEqual(request.data.access, { require_template: false, allowed_group_ids: [7], allowed_template_ids: [23] })
  }
}

async function SAVE(f, modify, outcome, whileSaving = () => {}) {
  const pending = f.holdNextSave()
  const request = f.page.waitForRequest(item => item.method() === 'PUT')
  await modify.click()
  await request
  await pending.started.promise
  try { await whileSaving() } finally { pending.result.resolve(outcome) }
}

async function viewerAndCreate(f) {
  const { page, labels, writes } = f
  await page.goto(f.url(nav), { waitUntil: 'domcontentloaded' })
  const readonlyTitle = page.getByRole('button', { name: ownerRole.name, exact: true })
  await readonlyTitle.focus()
  await readonlyTitle.press('Enter')
  const viewer = page.getByRole('dialog', { name: labels.adminRoles.viewRole, exact: true })
  await focusIs(viewer.getByRole('heading', { name: labels.adminRoles.viewRole, exact: true }))
  assert.equal(await viewer.getByRole('button', { name: labels.modify, exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'hidden' })
  await focusIs(readonlyTitle)
  const create = page.getByRole('button', { name: labels.adminRoles.createRole, exact: true })
  await create.focus()
  await create.press('Enter')
  const dialog = page.getByRole('dialog', { name: labels.adminRoles.createRole, exact: true })
  await focusIs(dialog.getByRole('textbox', { name: labels.name, exact: true }))
  await dialog.getByRole('button', { name: labels.create, exact: true }).click()
  assert.equal(await dialog.isVisible(), true)
  assert.deepEqual(writes, [])
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await focusIs(create)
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
  const run = async (label, check, options) => {
    const f = await fixture(browser, origin, options)
    await check(f)
    assert.deepEqual(f.errors, [])
    await f.page.close()
    console.log('PASS ' + label)
  }
  await run('role keyboard title/menu, focus, overlay, history', keyboardAndHistory)
  await run('role Access isolated 503/retry preserves ACL; pending, 409 and retry', queryFailureAndSave, { failGroups: true })
  await run('RTL grid: owner viewer and create focus, invalid form sends nothing', viewerAndCreate, { language: 'fa', view: 'grid' })
} finally {
  await browser?.close()
  await server.close()
}

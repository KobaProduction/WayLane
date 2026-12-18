// One synthetic browser case in the final built-application acceptance; no external calls.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { openFixtureServer } from './fsd-visual-parity.mjs'

const xrayPath = '/api/settings/traffic-accounting'
const blazePath = '/api/settings/blazecore-traffic-accounting'
const owner = { id: 1, username: 'accounting-fixture', role: { id: 1, is_owner: true, permissions: {} }, status: 'active' }
const session = 'accounting-synthetic-fixture'
const locale = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const title = leaf => locale['settings.trafficAccounting.' + leaf] ?? locale.settings.trafficAccounting[leaf]

function installFixture(page, origin, state) {
  return page.route('**/*', route => {
    const req = route.request()
    const { origin: received, pathname } = new URL(req.url())
    if (received !== origin) return route.abort()
    if (pathname === xrayPath && req.method() === 'PUT') {
      state.writes.push(req.postDataJSON())
      if (state.writes.length === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic account settings outage' } })
      state.enabled = req.postDataJSON().enabled
      return route.fulfill({ json: { enabled: state.enabled } })
    }
    if (req.method() !== 'GET' && req.method() !== 'HEAD') return route.abort()
    if (pathname === '/api/admin' && req.headers().authorization === 'Bearer ' + session) return route.fulfill({ json: owner })
    if (pathname === '/api/admin') return route.fulfill({ status: 401, json: {} })
    if (pathname === xrayPath) {
      state.reads++
      return route.fulfill({ json: { enabled: state.enabled } })
    }
    if (pathname === blazePath) return route.fulfill({ json: { enabled: false } })
    if (pathname.startsWith('/api/')) return route.fulfill({ json: {} })
    return route.continue()
  })
}

async function editorScenario(page, origin, state) {
  await page.goto(origin + '/#/settings/traffic-accounting')
  const toggle = page.locator('#traffic-accounting-enabled')
  await toggle.waitFor()
  await page.locator('#blazecore-accounting-enabled').waitFor()
  const save = page.getByTestId('traffic-accounting-save')
  assert.equal(await save.isDisabled(), true)
  await toggle.click()
  await save.click()
  await page.getByText(title('saveFailed'), { exact: true }).waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  assert.deepEqual(state.writes, [{ enabled: true }])
  await save.click()
  await page.getByText(title('saveSuccess'), { exact: true }).waitFor()
  assert.equal(await save.isDisabled(), true)
  assert.deepEqual(state.writes, [{ enabled: true }, { enabled: true }])
  assert.ok(state.reads >= 1 && state.enabled)
}

let server
let browser
try {
  assert.ok(process.env.WAYLANE_VISUAL_BUILD, 'Use the final production build')
  server = await openFixtureServer({ server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch().catch(error => {
    if (process.platform !== 'win32') throw error
    return chromium.launch({ channel: 'msedge' })
  })
  const page = await browser.newPage({ serviceWorkers: 'block', locale: 'en-US' })
  page.setDefaultTimeout(20000)
  await page.addInitScript(token => {
    localStorage.setItem('token', token)
    localStorage.setItem('i18nextLng', 'en')
  }, session)
  await page.routeWebSocket('**/*', socket => socket.close())
  const state = { enabled: false, writes: [], reads: 0 }
  await installFixture(page, origin, state)
  await editorScenario(page, origin, state)
  console.log('PASS traffic-accounting composition: preserve failed draft, retry one write, show saved state')
} finally {
  await browser?.close()
  await server?.close()
}

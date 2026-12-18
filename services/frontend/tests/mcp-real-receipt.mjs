// Invoked only by the synthetic opt-in backend suite. The owner token never appears in argv or logs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const fixture = JSON.parse(readFileSync(0, 'utf8'))
const origin = new URL(fixture.origin)
assert.equal(origin.protocol, 'http:')
assert.equal(origin.hostname, '127.0.0.1')
assert.ok(origin.port && origin.origin === fixture.origin)
assert.match(fixture.proposal, /^[a-f0-9-]{36}$/)
const receipt = '/api/management-approvals/' + fixture.proposal
const locale = JSON.parse(await readFile(new URL('../public/statics/locales/en.json', import.meta.url), 'utf8'))
const approveLabel = locale['managementReview.approve'] ?? locale.managementReview.approve
const browser = await chromium.launch().catch(error => {
  if (process.platform !== 'win32') throw error
  return chromium.launch({ channel: 'msedge' })
})

try {
  const page = await browser.newPage({ serviceWorkers: 'block', locale: 'en-US' })
  page.setDefaultTimeout(20000)
  let attempts = 0
  let statusReads = 0
  let committed = false
  await page.addInitScript(token => {
    localStorage.setItem('token', token)
    localStorage.setItem('i18nextLng', 'en')
  }, fixture.token)
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin.origin) return route.abort()
    if (url.pathname === receipt + '/decision' && req.method() === 'POST') {
      attempts++
      assert.equal(req.headers()['x-waylane-approval'], 'confirm')
      assert.equal(req.postDataJSON().decision, 'approve')
      const result = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
      const stored = await result.json()
      committed = result.status() === 200 && stored.state === 'applied' && stored.applied_revision === fixture.revision
      await result.dispose()
      return route.abort('failed') // Drop only the response after the real backend handled this exact request.
    }
    if (req.method() !== 'GET' && req.method() !== 'HEAD') return route.abort()
    if (committed && url.pathname === receipt) statusReads++
    return route.continue()
  })
  await page.goto(origin.origin + '/#/nodes/cores/approvals')
  const approve = page.getByRole('button', { name: approveLabel, exact: true })
  await approve.click()
  await page.getByText(new RegExp('Saved in panel.*Revision ' + fixture.revision + '\\b')).waitFor()
  assert.equal(await approve.count(), 0)
  assert.ok(committed, 'Backend must commit before receipt loss')
  assert.equal(attempts, 1)
  assert.equal(statusReads, 1)
  console.log('PASS official SDK proposal, one owner write, real persisted receipt after response loss')
} finally {
  await browser.close()
}

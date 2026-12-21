import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BLAZE_CORE_SECTION_NAV, XRAY_CORE_SECTION_NAV } from './core-section-nav'

test('Saved BlazeCore reuses shared section vocabulary and order', () => {
  assert.deepEqual(BLAZE_CORE_SECTION_NAV.map(item => item.id),
    ['inbounds', 'outbounds', 'chains', 'routing', 'balancers', 'dns', 'presets', 'advanced', 'assignments'])
  for (const section of ['inbounds', 'outbounds', 'chains', 'routing', 'balancers', 'dns', 'presets', 'advanced']) {
    const blaze = BLAZE_CORE_SECTION_NAV.find(item => item.id === section)
    const xray = XRAY_CORE_SECTION_NAV.find(item => item.id === section)
    assert.ok(blaze && xray)
    assert.equal(blaze.labelKey, xray.labelKey)
  }
})

test('All Blaze assignment headings are translated, unlike detached hard-coded tabs', () => {
  for (const language of ['ru', 'en', 'fa', 'zh']) {
    const locale = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8'))
    assert.ok(locale.coreEditor.blaze.assignments.trim(), language)
    assert.ok(locale.coreEditor.blaze.assignmentsHint.trim(), language)
  }
})

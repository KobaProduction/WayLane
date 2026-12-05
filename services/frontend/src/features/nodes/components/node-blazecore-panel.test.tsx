import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { blazePorts } from './node-blazecore-panel'
import { NODE_DETAIL_TABS, validNodeDetailTab } from './node-detail-tabs'

test('BlazeCore public profiles accept only distinct unprivileged ports', () => {
  assert.deepEqual(blazePorts({ vless: '18443', vmess: '', trojan: '18445' }), { vless: 18443, trojan: 18445 })
  assert.deepEqual(blazePorts({ vless: '', vmess: '', trojan: '' }), {})
  for (const draft of [
    { vless: '443', vmess: '', trojan: '' },
    { vless: '18443', vmess: '18443', trojan: '' },
    { vless: '1e4', vmess: '', trojan: '' },
    { vless: '', vmess: '', trojan: '65536' },
  ]) assert.equal(blazePorts(draft), null)
})

test('BlazeCore tab and localized operator warnings exist in every supported locale', () => {
  assert.ok(NODE_DETAIL_TABS.includes('blazecore'))
  assert.equal(validNodeDetailTab('blazecore'), 'blazecore')
  const ru = JSON.parse(readFileSync('public/statics/locales/ru.json', 'utf8')).nodes.blazecore
  for (const lang of ['en', 'fa', 'zh']) {
    const locale = JSON.parse(readFileSync('public/statics/locales/' + lang + '.json', 'utf8'))
    assert.equal(locale.nodes.details.tabs.blazecore, 'BlazeCore')
    assert.deepEqual(Object.keys(locale.nodes.blazecore).sort(), Object.keys(ru).sort())
    for (const key of ['applyWarning', 'groupWarning', 'billingWarning']) assert.ok(locale.nodes.blazecore[key])
  }
})

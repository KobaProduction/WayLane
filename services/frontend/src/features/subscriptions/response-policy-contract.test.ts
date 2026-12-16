import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  getNotice, withNotice, responsePolicyErrors, previewIsExplicitlyInert,
  reasonLabel, reconcileSavedResponsePolicyDraft,
} from './response-policy-contract'
import type { ResponsePolicy } from './response-policy-contract'

const empty: ResponsePolicy = { rules: [], notices: {} }

test('localized response text remains isolated by reason and language', () => {
  const ru = withNotice(empty, 'device_limit', 'ru', { title: 'Лимит', lines: ['Удалите старое'] })
  const en = withNotice(ru, 'device_limit', 'en', { title: 'Device limit', lines: ['Remove old device'] })
  assert.equal(getNotice(en, 'device_limit', 'ru').title, 'Лимит')
  assert.equal(getNotice(en, 'device_limit', 'en').title, 'Device limit')
  assert.equal(getNotice(en, 'device_limit', 'fa').title, '')
  assert.ok(responsePolicyErrors(ru).some(error => error.includes('английский')))
  assert.deepEqual(responsePolicyErrors(en), [])
  assert.deepEqual(empty.notices, {})
})

test('inert notice 200 is not a successful VPN configuration', () => {
  const common = { language: 'en' as const, matched_rule_id: 'r', preview_title: 'x', preview_lines: ['x'], note: '' }
  assert.equal(previewIsExplicitlyInert({
    ...common, decision: 'notice_200', status: 200, wire_format: 'links_base64',
  }), true)
  assert.equal(previewIsExplicitlyInert({
    ...common, decision: 'normal_subscription', status: 200, wire_format: null,
  }), false)
  assert.equal(reasonLabel('device_limit'), 'Превышен локальный лимит устройств')
})

test('built-in notices cover invalid links, unsafe headers still fail', () => {
  const active: ResponsePolicy = {
    ...empty,
    rules: [{
      id: 'a', name: 'Happ', reason: 'device_limit', ua_match: 'contains',
      ua_value: 'Happ', mode: 'notice_200',
    }],
  }
  assert.deepEqual(responsePolicyErrors(active), [])
  assert.ok(responsePolicyErrors({
    ...active, rules: [{ ...active.rules[0], response_headers: { 'New-URL': 'https://other.invalid' } }],
  }).some(error => error.includes('заголовок')))
  assert.deepEqual(responsePolicyErrors(withNotice(active, 'device_limit', 'en', {
    title: 'Limit', lines: ['Remove device'],
  })), [])
  assert.deepEqual(responsePolicyErrors({
    ...active, rules: [{
      ...active.rules[0], reason: 'invalid_link',
    }], notices: { invalid_link: { en: { title: 'Invalid', lines: ['No access'] } } },
  }), [])
  assert.ok(responsePolicyErrors({
    ...active, rules: [{
      ...active.rules[0], mode: 'http_error',
      response_headers: { 'Set-Cookie': 'session=secret' },
    }],
  }).some(error => error.includes('заголовок')))
})

test('slow save cannot erase newer local edits', () => {
  const submitted: ResponsePolicy = { ...empty }
  const persisted: ResponsePolicy = { ...submitted, rules: [] }
  assert.equal(reconcileSavedResponsePolicyDraft(submitted, submitted, persisted), persisted)
  const newer = { ...submitted, rules: [{
    id: 'later', name: 'Later', ua_match: 'exact' as const,
    ua_value: 'Happ', reason: 'client_blocked' as const, mode: 'http_error' as const,
  }] }
  assert.equal(reconcileSavedResponsePolicyDraft(newer, submitted, persisted), newer)
})

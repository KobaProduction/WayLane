import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyXhttpDraft, isPrivateXhttpBind, validXhttpDraft } from './xhttp-fields'

test('private VLESS/XHTTP listener accepts loopback and RFC1918 addresses only', () => {
  for (const host of ['127.0.0.1', '10.20.30.40', '172.16.0.1', '172.31.255.254', '192.168.1.1']) {
    assert.equal(isPrivateXhttpBind(host), true, host)
  }
  for (const host of ['0.0.0.0', '8.8.8.8', '169.254.1.1', '192.0.2.1', '172.32.0.1', '127.00.0.1', 'localhost', '::1']) {
    assert.equal(isPrivateXhttpBind(host), false, host)
  }
})

test('XHTTP draft validates bounded name, port, path before submitting a document revision', () => {
  const draft = { ...emptyXhttpDraft, name: 'private-xhttp', port: '29443', path: '/private-up' }
  assert.equal(validXhttpDraft(draft, true), true)
  for (const patch of [
    { name: 'waylane-owned' }, { name: '_red' }, { name: 'a'.repeat(65) }, { name: 'red/listener' }, { name: 'bad name' }, { name: '' },
    { port: '443' }, { port: '65536' }, { port: '29443x' },
    { path: '' }, { path: 'relative' }, { path: '//duplicate' },
    { path: '/query?bad' }, { path: '/fragment#bad' }, { path: '/bad path' },
  ]) assert.equal(validXhttpDraft({ ...draft, ...patch }, true), false, JSON.stringify(patch))
  for (const name of ['_edge', 'Москва', 'x'.repeat(65), 'x'.repeat(128)]) {
    assert.equal(validXhttpDraft({ ...draft, name }, false), true)
    assert.equal(validXhttpDraft({ ...draft, name }, true), false)
  }
  assert.equal(validXhttpDraft({ ...draft, name: 'wl-inline-test' }, true), false)
  assert.equal(validXhttpDraft({ ...draft, name: '1' + 'x'.repeat(63) }, true), true)
})

test('an existing XHTTP listener with a non-private bind must be moved to a private IPv4 before saving', () => {
  const existing = { name: 'imported-xhttp', bindHost: '8.8.8.8', port: '29443', path: '/private-up' }
  assert.equal(validXhttpDraft(existing, false), false)
  assert.equal(validXhttpDraft({ ...existing, bindHost: '10.20.30.40' }, false), true)
})

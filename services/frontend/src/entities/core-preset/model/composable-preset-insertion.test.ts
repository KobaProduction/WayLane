import { test } from 'node:test'
import assert from 'node:assert/strict'
import { insertPresetAtPointer, presetReference, presetWholeValue, validNativePresetPointer } from './composable-preset-insertion'

const id = '7c08dd83-e188-43da-8aa2-644ad4486e7c'
const block = { kind: 'block' as const, id, revision: 3 }
const tls = { kind: 'tls' as const, id, revision: null }

test('Whole-value refs use only percent delimiters, with pinned versions when selected', () => {
  assert.equal(presetReference(block), `%preset:block:${id}@3%`)
  assert.equal(presetReference(tls), `%preset:tls:${id}%`)
  assert.deepEqual(presetWholeValue(tls), {
    certificate: `%preset:tls:${id}:certificate%`,
    private_key: `%preset:tls:${id}:private_key%`,
  })
  assert.equal(insertPresetAtPointer('{}', block, 'replace'), JSON.stringify(`%preset:block:${id}@3%`, null, 2))
  assert.deepEqual(JSON.parse(insertPresetAtPointer('{}', tls, 'replace')), presetWholeValue(tls))
})

test('Layer complete object and list blocks without duplicating secret values', () => {
  assert.deepEqual(JSON.parse(insertPresetAtPointer('{"network":"tcp"}', block, 'merge')),
    { $merge: [{ network: 'tcp' }, `%preset:block:${id}@3%`] })
  assert.deepEqual(JSON.parse(insertPresetAtPointer('[1,2]', block, 'concat')),
    { $concat: [[1, 2], `%preset:block:${id}@3%`] })
  assert.deepEqual(JSON.parse(insertPresetAtPointer('{"tls":{}}', tls, 'merge', '/tls')),
    { tls: presetWholeValue(tls) })
  assert.deepEqual(JSON.parse(insertPresetAtPointer('{"routes":[{"index":0}]}', block, 'replace', '/routes/0')),
    { routes: [`%preset:block:${id}@3%`] })
  assert.deepEqual(JSON.parse(insertPresetAtPointer('{"rules":{}}', block, 'replace', '/rules/selected')),
    { rules: { selected: `%preset:block:${id}@3%` } })
})

test('Native preset pointer accepts server-named entries and legacy numeric pointers with safe escapes', () => {
  for (const value of ['/0', '/12/protocol/password', '/0/routes/1', '/0/tls~1cert',
    '/inbounds/test-listener/rules', '/outbounds/egress-a/protocol', '/groups/site~1group', '/certificates/site~0pair/data']) {
    assert.equal(validNativePresetPointer(value), true, value)
  }
  for (const value of ['', '/', '/a/protocol', '/00/protocol', '/-1/protocol', '/0/__proto__',
    '/0/constructor', '/0/~2', '/0//password', '/0/' + 'a'.repeat(260), '/inbounds', '/groups/', '/settings/site',
    '/certificates/__proto__/data', '/inbounds/constructor/rules', '/outbounds/site~2key', '/inbounds/' + 'a'.repeat(256)]) {
    assert.equal(validNativePresetPointer(value), false, value)
  }
})

test('Pointer operations cannot escape JSON document or construct partial-string secrets', () => {
  for (const pointer of ['~0', '/__proto__', '/constructor', '/prototype', '/foo/~2', '/no-parent/child', '/arr/7']) {
    assert.throws(() => insertPresetAtPointer('{"arr":[1]}', block, 'replace', pointer), pointer)
  }
  assert.throws(() => insertPresetAtPointer('{invalid', block, 'replace'))
  assert.throws(() => insertPresetAtPointer('[]', block, 'merge'))
  assert.throws(() => insertPresetAtPointer('{}', block, 'concat'))
  assert.throws(() => insertPresetAtPointer('[]', tls, 'concat'))
  assert.throws(() => insertPresetAtPointer('{}', block, 'merge', '/missing'))
  assert.deepEqual(JSON.parse(insertPresetAtPointer('{"network":"tcp"}', block, 'replace', '/route')),
    { network: 'tcp', route: `%preset:block:${id}@3%` })
})

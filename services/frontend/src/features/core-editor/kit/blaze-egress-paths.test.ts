import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(`src/features/core-editor/components/blaze/${file}`, 'utf8')

test('Native egress chain graph uses ordered API paths and hides host/key attributes', () => {
  const source = read('blazecore-egress-paths.tsx')
  const outbound = read('blazecore-outbounds-section.tsx')
  assert.ok(source.includes('path.hops.map'))
  assert.ok(source.includes('join(\' / \')'))
  assert.ok(source.includes('overflow-x-auto'))
  assert.ok(outbound.includes('<BlazeCoreEgressPaths group={selectedGroup}'))
  assert.ok(outbound.includes('onEditHop='))
  assert.ok(source.includes('onEditHop(path.member, step, layers[0] as'))
  assert.ok(source.includes('position={0}'))
  assert.ok(source.includes('position={step + 1}'))
  assert.ok(!source.includes('value={hop.privateKey}'))
  assert.ok(!source.includes('hop.address'))
  assert.ok(source.includes('onBindPreset(path.member, step'))
})

test('Egress path graph labels exist in all existing PasarGuard UI locales', () => {
  for (const language of ['ru', 'en', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
    for (const key of ['egressPathTitle','egressPathUnknown','egressPathDefault','egressPathProtected','egressPathCount', 'egressEndpointChange',
      'egressEndpointEditTitle', 'egressEndpointWriteOnly', 'egressEndpointSaved']) {
      assert.ok(labels[key], `${language}: ${key}`)
    }
  }
})

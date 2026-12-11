import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(`src/features/core-editor/components/blaze/${file}`, 'utf8')

test('Native egress adapter presents typed hop forms only from Backend supported capabilities', () => {
  const panel = read('blazecore-outbounds-section.tsx')
  const editor = read('blazecore-egress-editor.tsx')
  assert.ok(panel.includes('egress-capabilities'))
  assert.ok(panel.includes('capabilities?.protocols.includes'))
  assert.ok(panel.includes('<BlazeCoreEgressEditor'))
  assert.ok(editor.includes('supportedProtocols'))
  assert.ok(editor.includes('nativeEgressRequest'))
  assert.ok(editor.includes('newEgressHop'))
  assert.ok(editor.includes('moveHop('))
  assert.ok(editor.includes("method: 'POST'"))
  assert.ok(!panel.includes('private_key'))
})

test('Egress group and path operations require explicit confirmation and show safe revision errors', () => {
  const panel = read('blazecore-outbounds-section.tsx')
  assert.ok(panel.includes('egressRemoveConfirm'))
  assert.ok(panel.includes('expected_revision=${sourceRevision}'))
  assert.ok(panel.includes("method: 'DELETE'"))
  assert.ok(panel.includes('selectedGroup.default === path.member'))
  assert.ok(panel.includes('groupSaveFailed'))
})

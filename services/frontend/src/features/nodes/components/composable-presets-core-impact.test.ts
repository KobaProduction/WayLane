import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Global catalog impact links saved Core users without opening private native keys or Node identities', () => {
  const source = readFileSync('src/features/nodes/components/composable-presets-panel.tsx', 'utf8')
  assert.ok(source.includes('impact.dependent_cores.map'))
  assert.ok(source.includes('to={`/nodes/cores/${item.id}?tab=presets`}'))
  assert.ok(!source.includes('impact.assigned_node_count'))
  assert.ok(!source.includes('encrypted_document'))
})

test('Reusable block editor fetches Backend native kind schema and reuses PasarGuard JSON component', () => {
  const source = readFileSync('src/features/nodes/components/composable-presets-panel.tsx', 'utf8')
  assert.ok(source.includes('`${endpoint}/capabilities`'))
  assert.ok(source.includes('capabilities.blazecore.map'))
  assert.ok(source.includes('<JsonCodeEditorPanel'))
  assert.ok(!source.includes('<Textarea'))
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(`src/features/core-editor/components/blaze/${file}`, 'utf8')

test('native routing reuses PasarGuard overview layout without relying on raw private JSON', () => {
  const topology = read('blazecore-routing-topology.tsx')
  const editor = read('blazecore-routing-section.tsx')
  assert.ok(topology.includes('role="list"'))
  assert.ok(topology.includes('item.mode === \'group\''))
  assert.ok(topology.includes('item.missing_group'))
  assert.ok(topology.includes('path.hops.map'))
  assert.ok(topology.includes('group.paths.slice(0, 4)'))
  assert.ok(topology.includes('topologyDescription'))
  assert.ok(editor.includes('<BlazeCoreRoutingTopology graph={graph} />'))
  assert.ok(!topology.includes('private_key'))
  assert.ok(!topology.includes('password'))
})

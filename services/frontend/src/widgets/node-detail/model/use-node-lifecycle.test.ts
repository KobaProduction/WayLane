import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('node lifecycle uses accessible app confirmations instead of blocking native dialogs', () => {
  const source = [
    'src/widgets/node-detail/ui/node-registry-panel.tsx',
    'src/widgets/node-detail/ui/node-registry-panel-operations.tsx',
    'src/widgets/node-detail/model/use-node-lifecycle.ts',
    'src/widgets/node-detail/model/release-workflow.ts',
    'src/entities/node/api/release-operation.ts',
  ].map(path => readFileSync(path, 'utf8')).join('\n')
  assert.doesNotMatch(source, /window\.confirm\(/)
  assert.match(source, /case 'confirm': return releaseConfirmation/)
  assert.match(source, /expected_generation = intent\.expectedGeneration/)
  assert.match(source, /open=\{releaseConfirmation !== null\}/)
  assert.match(source, /void confirmNodeLifecycle\(\)/)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('node lifecycle uses accessible app confirmations instead of blocking native dialogs', () => {
  const source = [
    'src/widgets/node-detail/ui/node-registry-panel.tsx',
    'src/widgets/node-detail/ui/node-registry-panel-operations.tsx',
    'src/widgets/node-detail/model/use-node-lifecycle.ts',
  ].map(path => readFileSync(path, 'utf8')).join('\n')
  assert.doesNotMatch(source, /window\.confirm\(/)
  assert.match(source, /setReleaseConfirmation\(\{ uuid, action, image, generation:/)
  assert.match(source, /expected_generation: generation/)
  assert.match(source, /open=\{releaseConfirmation !== null\}/)
  assert.match(source, /void confirmNodeLifecycle\(\)/)
})

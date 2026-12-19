import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const readWidget = (name: string) => readFileSync('src/widgets/core-presets/ui/' + name, 'utf8')

test('Global catalog impact links saved Core users without opening private native keys or Node identities', () => {
  const panel = readWidget('composable-presets-panel.tsx')
  const views = readWidget('composable-preset-views.tsx')
  const state = readWidget('composable-preset-state.ts')

  assert.match(panel, /<ComposablePresetDetails\b/)
  assert.match(views, /<ComposablePresetImpact\b/)
  assert.ok(views.includes('impact.dependent_cores.map'))
  assert.ok(views.includes("to={coreConfigurationDocumentUrl(item.id, 'xray', 'presets')}"))
  const reachableSources = [panel, views, state].join('\n')
  assert.doesNotMatch(reachableSources, /impact\.assigned_node_count/)
  assert.doesNotMatch(reachableSources, /encrypted_document/)
})

test('Reusable block editor fetches Backend native kind schema and reuses PasarGuard JSON component', () => {
  const panel = readWidget('composable-presets-panel.tsx')
  const views = readWidget('composable-preset-views.tsx')
  const state = readWidget('composable-preset-state.ts')

  assert.match(panel, /useComposableCatalog\(\)/)
  assert.match(panel, /<ComposablePresetEditor\b/)
  assert.match(state, /usePresetResource<BlockCapabilities>\(endpoint \+ '\/capabilities'\)/)
  assert.match(state, /\$fetch<T>\(path, \{ signal, retry: 0 \}\)/)
  assert.ok(views.includes('capabilities.blazecore.map'))
  assert.match(views, /<JsonCodeEditorPanel\b/)
  assert.doesNotMatch([panel, views].join('\n'), /<Textarea\b/)
})

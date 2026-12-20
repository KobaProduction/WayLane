import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('node details expose lifecycle and saved configuration assignment without inline editors', () => {
  const layout = readFileSync('src/pages/nodes-layout/ui/nodes-layout-page.tsx', 'utf8')
  assert.match(layout, /!isNodeDetailPage && \(/, 'Outer page header must not duplicate Node detail title')
  const detail = readFileSync('src/widgets/node-detail/ui/node-registry-panel.tsx', 'utf8')
  const overview = readFileSync('src/widgets/node-detail/ui/node-registry-panel-overview.tsx', 'utf8')
  const form = readFileSync('src/widgets/node-detail/ui/server-core-form.tsx', 'utf8')
  const blaze = readFileSync('src/widgets/node-detail/ui/node-blazecore-panel.tsx', 'utf8')
  const workspace = detail + overview + form + blaze
  assert.match(detail, /<NodeRegistryHeader\b/)
  assert.match(detail, /<ServerCoreForm\b/)
  assert.match(form, /<ConfigurationPicker\b/)
  assert.match(detail, /<RuntimeActions[\s\S]*<RevokeNodeRegistration/)
  assert.doesNotMatch(detail + form, /<StopCore|<DisabledCore/)
  assert.match(form, /confirmedRunning\(active\[0\]\) \|\| confirmedDisabled\(active\[0\]\)/)
  assert.match(overview, /<TooltipContent/)
  assert.doesNotMatch(workspace, /NodeBlazeCoreNativeEditor|NodeXrayRuntimeControls|NodeRegistryXraySection|NodeXrayClientManagement/)
  assert.doesNotMatch(workspace, /BlazePublicProfile|BlazeAccessControls|NodeSubscriptionSync|NodeTLSBindings|window\.confirm\s*\(/)
})


test('TLS selection belongs to Core configuration without a Node assignment tab', () => {
  const workspace = readFileSync('src/widgets/tls-workspace/ui/tls-workspace.tsx', 'utf8')
  const actions = readFileSync('src/widgets/tls-workspace/model/use-tls-workspace.ts', 'utf8')
  assert.doesNotMatch(workspace, /TlsBindingTab|tab=bindings/)
  assert.doesNotMatch(actions, /node-registry|applyAll|selectedTarget/)
})

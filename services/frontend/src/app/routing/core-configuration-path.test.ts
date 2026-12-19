import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canonicalCoreConfigurationPath, isCoreConfigurationEditor } from './core-configuration-path'

test('Core configurations normalize only the exact old directory and detail links', () => {
  assert.equal(canonicalCoreConfigurationPath('/nodes/cores'), '/core-configurations')
  assert.equal(canonicalCoreConfigurationPath('/nodes/cores/approvals'), '/core-configurations/approvals')
  assert.equal(canonicalCoreConfigurationPath('/nodes/cores/8c78b803-9add-4914-86a2-4513e5bafba9'), '/core-configurations/8c78b803-9add-4914-86a2-4513e5bafba9')
  assert.equal(canonicalCoreConfigurationPath('/nodes/cores-not-a-catalogue'), '/nodes/cores-not-a-catalogue')
  assert.equal(isCoreConfigurationEditor('/core-configurations/approvals'), false)
  assert.equal(isCoreConfigurationEditor('/core-configurations/16'), true)
})

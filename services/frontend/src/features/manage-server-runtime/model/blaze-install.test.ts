import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blazeInstallFailure, queuedGeneration, type BlazeInstall } from './blaze-install'

const command: BlazeInstall = {
  action: 'deploy', expected_generation: 7,
  release: { id: 'release', catalog_revision: 'reviewed', expected_digest: 'sha256:' + 'a'.repeat(64) },
}
const receipt = { action: 'deploy', status: 'pending', generation: 8, experimental: true }

test('only the next pending deployment acknowledges the reviewed BlazeCore install', () => {
  assert.equal(queuedGeneration(command, receipt), 8)
  for (const response of [null, {}, { ...receipt, action: 'stop' }, { ...receipt, status: 'running' },
    { ...receipt, generation: 7 }, { ...receipt, generation: 9 }, { ...receipt, generation: '8' }]) {
    assert.throws(() => queuedGeneration(command, response), (error: unknown) =>
      blazeInstallFailure(error) === 'nodes.blazecore.operationUnknown')
  }
})

test('a stale catalog requires another review, while lost responses require checking the node', () => {
  assert.equal(blazeInstallFailure({ status: 409 }), 'nodes.blazecore.releaseCatalogStale')
  for (const error of [new Error('connection lost'), { status: 408 }, { status: 503 }]) {
    assert.equal(blazeInstallFailure(error), 'nodes.blazecore.operationUnknown')
  }
  assert.equal(blazeInstallFailure({ status: 403 }), 'runtime.failed')
})

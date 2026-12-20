import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isXrayImage, type OfficialCoreRelease } from './core-release-contract'

test('Xray selects only the official image whose tag matches the displayed version', () => {
  const row: OfficialCoreRelease = { id: 'gh:1', provider: 'xtls_oci_v1', version: '26.11.9', tag: 'v26.11.9',
    channel: 'stable', status: 'preparable', published_at: '2026-12-01T00:00:00Z', source_sha: 'a'.repeat(40) }
  assert.ok(isXrayImage(row))
  assert.ok(!isXrayImage({ ...row, provider: 'github_linux_amd64_archive_v1' }))
  assert.ok(!isXrayImage({ ...row, tag: 'v26.10.1' }))
  assert.ok(!isXrayImage({ ...row, tag: 'vlatest', version: 'latest' }))
})

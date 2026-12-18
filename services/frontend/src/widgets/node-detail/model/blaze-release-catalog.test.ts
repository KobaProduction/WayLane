import assert from 'node:assert/strict'
import { test } from 'node:test'
import { confirmedBlazeRuntime, exactReleaseConfirmation, parseReleaseCatalog, releaseCommand, releaseMayStart } from './blaze-release-catalog'

const digest = 'sha256:' + 'a'.repeat(64)
const stable = {
  id: 'release-7', channel: 'stable', tag: 'v4.21', version: '4.21', published_at: '2026-02-05T00:00:00Z',
  source_sha: 'f'.repeat(40), image: 'ghcr.io/kobaproduction/blazecore@' + digest, status: 'selectable',
}
const candidate = {
  ...stable, id: 'release-8', channel: 'prerelease', tag: 'v4.22-rc1', version: '4.22-rc1', source_sha: null, image: null, status: 'registry_unavailable',
}
const catalog = { catalog_revision: 'snapshot-1', observed_at: '2026-02-05T00:10:00Z', status: 'partial',
  releases: [stable, candidate], historical: [] }

test('release selection is pinned to server review, mutable or historical images and running Nodes are not deployable', () => {
  const parsed = parseReleaseCatalog(catalog)!
  assert.ok(parsed)
  assert.equal(parsed.releases[1].channel, 'prerelease')
  const command = releaseCommand(parsed, stable.id, 0)
  assert.deepEqual(command, {
    action: 'deploy', expected_generation: 0,
    release: { id: stable.id, catalog_revision: 'snapshot-1', expected_digest: digest },
  })
  assert.equal(releaseCommand(parsed, candidate.id, 0), null, 'registry evidence is required')
  assert.equal(releaseCommand(parsed, 'historical_id', 0), null, 'history is not a deployment choice')
  assert.equal(exactReleaseConfirmation(command!, releaseCommand({ ...parsed, catalog_revision: 'new' }, stable.id, 0)), false)
  assert.equal(exactReleaseConfirmation(command!, releaseCommand(parsed, stable.id, 1)), false)
  for (const image of ['ghcr.io/kobaproduction/blazecore:latest', 'ghcr.io/arthurkoba/blazecore@' + digest])
    assert.equal(parseReleaseCatalog({ ...catalog, releases: [{ ...stable, image }] }), null)
  for (const status of ['running', 'pending', 'error'])
    assert.equal(releaseMayStart({ configured: true, generation: 1, status }), false)
  const stopped = { configured: true, generation: 1, status: 'stopped' }
  assert.equal(releaseMayStart(stopped), false, 'a stop needs an exact acknowledged receipt')
  assert.equal(releaseMayStart({ ...stopped, applied_generation: 1, reported_at: catalog.observed_at }), true)
  assert.equal(parseReleaseCatalog({ ...catalog, releases: [{ ...stable, provider: 'archive' }] }), null)
  const runtime = { configured: true, image: stable.image, generation: 2, applied_generation: 2,
    reported_at: catalog.observed_at, reported_version: stable.version }
  assert.equal(confirmedBlazeRuntime({ ...runtime, status: 'pending' }), null)
  assert.equal(confirmedBlazeRuntime({ ...runtime, status: 'running', applied_generation: 1 }), null)
  assert.equal(confirmedBlazeRuntime({ ...runtime, status: 'running', reported_version: null }), null)
  assert.equal(confirmedBlazeRuntime({ ...runtime, status: 'running' })?.version, stable.version)
})

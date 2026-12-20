import assert from 'node:assert/strict'
import { test } from 'node:test'
import { corePicker, displayedImage, imageNotice, noticeAction, releasePicker, selectImage, unchangedReview } from './install-selection'

const choice = { catalog_revision: 'original', release_id: 'a', expected_digest: 'first' }
const image = { id: 'a', tag: 'v0.38', channel: 'prerelease', blocked: false, notice: '', choice }
const stable = { ...image, id: 'b', tag: 'v0.33', channel: 'stable', choice: { ...choice, release_id: 'b' } }

test('a missing or blocked explicit version cannot fall back to another release', () => {
  assert.equal(selectImage([image, stable], ''), stable)
  assert.equal(selectImage([image, stable], image.id), image)
  assert.equal(selectImage([stable], image.id), undefined)
  assert.equal(selectImage([{ ...image, blocked: true }, stable], image.id), undefined)
})

test('only the reviewed image on the reviewed generation can be installed', () => {
  const review = { image, generation: 1 }
  assert.ok(unchangedReview(review, { ...image }, 1))
  assert.ok(!unchangedReview(review, image, 2))
  for (const changed of [stable, undefined, { ...image, blocked: true }, { ...image, tag: 'v0.39' },
    { ...image, choice: { ...choice, catalog_revision: 'new' } }, { ...image, choice: { ...choice, expected_digest: 'second' } }]) {
    assert.ok(!unchangedReview(review, changed, 1))
  }
})

test('registry permissions are reported only on explicit authentication failure', () => {
  const status = 'registry_unavailable'
  assert.equal(imageNotice({ status, reason: 'registry_auth_required' }), 'serverInfo.registry')
  assert.equal(imageNotice({ status }), 'serverInfo.registryOffline')
  assert.equal(imageNotice({ status: 'unverified' }), 'serverInfo.unavailable')
  assert.equal(imageNotice({ status: 'incompatible_node' }), 'serverInfo.incompatible')
})

test('the release picker shows the specific cause when an image is unavailable', () => {
  const status = 'unverified'
  assert.equal(imageNotice({ status, reason: 'image_metadata_unverified' }), 'serverInfo.imageMismatch')
  assert.equal(imageNotice({ status, reason: 'source_unverified' }), 'serverInfo.sourceMissing')
  assert.equal(imageNotice({ status, reason: 'official_attestation_unverified' }), 'serverInfo.stableSignature')
  assert.equal(imageNotice({ status: 'registry_unavailable', reason: 'registry_image_unavailable' }), 'serverInfo.imageMissing')
})

test('registry denial preserves browsable tags without granting an install choice', () => {
  const denied = [image, stable].map(item => ({ ...item, blocked: true }))
  assert.equal(displayedImage(denied, '')?.tag, stable.tag)
  assert.equal(displayedImage(denied, image.id)?.tag, image.tag)
  assert.equal(displayedImage(denied, 'missing'), undefined)
  assert.equal(selectImage(denied, ''), undefined)
  assert.equal(selectImage(denied, image.id), undefined)
})

test('only missing registry credentials need a separate action', () => {
  const update = imageNotice({ status: 'incompatible_node', reason: 'registry_pull_capability_missing' })
  assert.equal(update, 'serverInfo.pullUpdate')
  for (const reason of [update, 'serverInfo.incompatible', 'serverInfo.needsStop', 'serverInfo.unavailable']) {
    assert.equal(noticeAction(reason), 'none')
  }
  assert.equal(noticeAction('serverInfo.registry'), 'configure')
  assert.equal(noticeAction('serverInfo.registryOffline'), 'none')
  assert.equal(noticeAction('serverInfo.catalogFailed'), 'none')
})

test('nightly selection stays on the exact image when the running core stops', () => {
  const nightly = { ...image, channel: 'nightly', requiresStop: true }
  const selection = { channel: 'prerelease', id: nightly.id }
  const available = { ...nightly, requiresStop: false }
  assert.equal(releasePicker([stable, nightly], undefined, '0.38').release, nightly)
  assert.equal(releasePicker([stable, available], selection).release, available)
  assert.equal(releasePicker([stable, { ...image, id: 'preview' }], selection).release, undefined)
  assert.deepEqual(releasePicker([stable], { ...selection, id: '' }).images, [])
  assert.equal(unchangedReview({ image: available, generation: 1 }, image, 1), false)
})

test('the preview selector groups nightly builds and previews without reclassifying the artifacts', () => {
  const nightly = { ...image, id: 'n', channel: 'nightly' }
  const picked = releasePicker([stable, image, nightly], { channel: 'prerelease', id: 'n' })
  assert.deepEqual(picked.images, [image, nightly])
  assert.equal(picked.release?.channel, 'nightly')
  assert.equal(releasePicker([nightly], undefined, '0.38').channel, 'prerelease')
})

test('disabled core resumes the installed version even when the catalog cannot supply it', () => {
  for (const images of [[], [stable], [stable, { ...image, blocked: true }]]) {
    const picker = corePicker(images, undefined, '0.38', true)
    assert.equal(picker.resume, true)
    assert.equal(picker.release, undefined)
    assert.equal(picker.localTag ?? displayedImage(picker.images, picker.id)?.tag, 'v0.38')
  }
})

test('switching a disabled core version requires an explicit available choice', () => {
  const pick = (id: string) => corePicker([stable, image], { channel: 'stable', id }, '0.38', true)
  assert.equal(pick(stable.id).release, stable)
  assert.equal(pick('missing').release, undefined)
  assert.equal(pick('missing').resume, false)
  assert.equal(corePicker([image], undefined, '0.38', false).resume, false)
})

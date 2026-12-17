import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BLAZE_NIGHTLY_IMAGE, BLAZE_STABLE_IMAGE, approvedBlazeImage, blazePorts, blazeReleaseImage, savedProfileBlock, blazeDocumentTransport, blazeGenerationSettled, blazeQueueOutcomeUnknown, blazeTargetBlock } from '../model/blaze-node-profile'
import { NODE_DETAIL_TABS, validNodeDetailTab } from '@/entities/node'

test('BlazeCore public profiles accept only distinct unprivileged ports', () => {
  assert.deepEqual(blazePorts({ vless: '18443', vmess: '', trojan: '18445' }), { vless: 18443, trojan: 18445 })
  assert.deepEqual(blazePorts({ vless: '', vmess: '', trojan: '' }), {})
  for (const draft of [
    { vless: '443', vmess: '', trojan: '' },
    { vless: '18443', vmess: '18443', trojan: '' },
    { vless: '1e4', vmess: '', trojan: '' },
    { vless: '', vmess: '', trojan: '65536' },
  ]) assert.equal(blazePorts(draft), null)
})

test('BlazeCore Stable, Nightly and custom release selection use immutable official OCI digests', () => {
  assert.equal(blazeReleaseImage('stable', ''), BLAZE_STABLE_IMAGE)
  assert.equal(blazeReleaseImage('nightly', ''), BLAZE_NIGHTLY_IMAGE)
  assert.equal(blazeReleaseImage('custom', ' ' + BLAZE_NIGHTLY_IMAGE + ' '), BLAZE_NIGHTLY_IMAGE)
  for (const image of [BLAZE_STABLE_IMAGE, BLAZE_NIGHTLY_IMAGE]) assert.equal(approvedBlazeImage(image), true)
  for (const image of ['', 'ghcr.io/arthurkoba/blazecore:latest',
    'ghcr.io/other/blazecore@sha256:' + 'a'.repeat(64),
    'ghcr.io/arthurkoba/blazecore@sha256:' + 'A'.repeat(64),
    BLAZE_STABLE_IMAGE + ':latest', BLAZE_STABLE_IMAGE.slice(0, -1)]) {
    assert.equal(approvedBlazeImage(image), false)
  }
})

test('BlazeCore tab and localized operator warnings exist in every supported locale', () => {
  assert.ok(NODE_DETAIL_TABS.includes('blazecore'))
  assert.equal(validNodeDetailTab('blazecore'), 'blazecore')
  const ru = JSON.parse(readFileSync('public/statics/locales/ru.json', 'utf8')).nodes.blazecore
  for (const lang of ['en', 'fa', 'zh']) {
    const locale = JSON.parse(readFileSync('public/statics/locales/' + lang + '.json', 'utf8'))
    assert.equal(locale.nodes.details.tabs.blazecore, 'BlazeCore')
    assert.deepEqual(Object.keys(locale.nodes.blazecore).sort(), Object.keys(ru).sort())
    for (const key of ['applyWarning', 'groupWarning', 'billingWarning', 'releaseChannel', 'releaseSwitchWarning', 'releaseUnsupported', 'nativePlainMode', 'nativeCodeMode']) {
      assert.ok(locale.nodes.blazecore[key])
    }
    assert.ok(!locale.nodes.blazecore.deploy.includes('Stable'))
    assert.ok(!locale.nodes.blazecore.deployWarning.includes('Stable'))
  }
})

test('saved profile preflight refuses older nodes, pending or recovering profiles', () => {
  assert.equal(savedProfileBlock(false, null), 'updateNode')
  assert.equal(savedProfileBlock(true, { status: 'pending', last_error: null }), 'waitingForNode')
  assert.equal(savedProfileBlock(true, { status: 'failed', last_error: 'profile_uncertain' }), 'profile_uncertain')
  assert.equal(savedProfileBlock(true, { status: 'failed', last_error: 'profile_recovery_required' }), 'profile_recovery_required')
  assert.equal(savedProfileBlock(true, { status: 'ready', last_error: null }), null)
})

test('document transport is not inferred from the old native or document flags alone', () => {
  const ordinary = ['blazecore.native-config', 'blazecore.document.v1']
  assert.equal(blazeDocumentTransport(ordinary), false)
  assert.equal(blazeDocumentTransport(['blazecore.swap.v1']), false)
  assert.equal(blazeDocumentTransport([...ordinary, 'blazecore.swap.v1']), true)
})

test('saved assignment prefilter matches both current revisions and reports blocked legacy targets', () => {
  const target = { node_uuid: 'node-a', display_name: 'Local test node', generation: 4, profile_revision: 9 }
  assert.equal(blazeTargetBlock({}, target), 'legacySavedDocument')
  assert.equal(blazeTargetBlock({ targets: [] }, target), 'nodeUnavailable')
  assert.equal(blazeTargetBlock({ targets: [], blocked: [{ ...target, reason: 'legacyProfile' }] }, target), 'legacyProfile')
  assert.equal(blazeTargetBlock({ targets: [{ ...target, generation: 5 }] }, target), 'staleNode')
  assert.equal(blazeTargetBlock({ targets: [{ ...target, profile_revision: 10 }] }, target), 'staleNode')
  assert.equal(blazeTargetBlock({ targets: [target] }, target), null)
})

test('lifecycle observation does not mistake pending or mismatched application for a receipt', () => {
  const report = { configured: true, generation: 4, applied_generation: 3, status: 'pending' }
  assert.equal(blazeGenerationSettled(report, 4), false)
  assert.equal(blazeGenerationSettled({ ...report, status: 'running' }, 4), false)
  assert.equal(blazeGenerationSettled({ ...report, status: 'running', applied_generation: 4 }, 4), true)
  assert.equal(blazeGenerationSettled({ ...report, status: 'error' }, 4), true)
  assert.equal(blazeGenerationSettled({ ...report, generation: 5 }, 4), true)
  assert.equal(blazeGenerationSettled({ ...report, generation: 3 }, 4), false)
})

test('lost lifecycle replies are distinguished from definite rejection', () => {
  assert.equal(blazeQueueOutcomeUnknown(new Error('connection lost')), true)
  assert.equal(blazeQueueOutcomeUnknown({ status: 408 }), true)
  assert.equal(blazeQueueOutcomeUnknown({ status: 503 }), true)
  assert.equal(blazeQueueOutcomeUnknown({ status: 409 }), false)
  assert.equal(blazeQueueOutcomeUnknown({ status: 403 }), false)
})

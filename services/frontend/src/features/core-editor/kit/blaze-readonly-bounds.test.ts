import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Native saved Core read-only user sees summary but does not request cores.update projections', () => {
  const source = readFileSync('src/features/core-editor/components/blaze/blazecore-inbounds-section.tsx', 'utf8')
  assert.ok(source.includes('if (!canEdit)'))
  assert.ok(source.includes('`${url}/inbounds`'))
  assert.ok(!source.includes('Promise.all(['))
  assert.ok(source.includes('setLoadedSnapshot({ revision: sourceRevision, proxies: [], xhttp: [], wireguard: [], wireguard_peers: [], reality: [], tls: [] })'))
  assert.ok(source.includes('const directEdit = canEdit && !disableImmediateWrites'))
  assert.ok(source.includes('getRowActions={row => {'))
  assert.ok(source.includes('if (directEdit && row.editable'))
  assert.ok(source.includes('return [...(!row.editable ?'))
  assert.ok(source.includes('canStage && snapshot.revision === sourceRevision && !editing'))
  assert.ok(source.includes('toolbarActions={canStage ?'))
  assert.ok(source.includes('canEdit ? tr(\'inboundInspectDescription\') : tr(\'nativeNoAccess\')'))
})

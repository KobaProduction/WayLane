import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Native saved Core read-only user sees summary but does not request cores.update projections', () => {
  const source = readFileSync('src/features/core-editor/ui/blaze/blazecore-inbounds-section.tsx', 'utf8')
  assert.match(source, /if \(!canEdit\) \{[\s\S]*?setLoadedSnapshot\(emptyInboundSnapshot\(sourceRevision\)\)[\s\S]*?return[\s\S]*?\$fetch<NativeInboundSnapshot>\(/)
  assert.ok(source.includes('`${url}/inbounds`'))
  assert.ok(!source.includes('Promise.all(['))
  assert.match(source, /function emptyInboundSnapshot\(revision: number\)[\s\S]*?return \{ revision, proxies: \[\], xhttp: \[\], wireguard: \[\], wireguard_peers: \[\], reality: \[\], tls: \[\] \}/)
  assert.ok(source.includes('const directEdit = canEdit && !disableImmediateWrites'))
  assert.ok(source.includes('const canStage = canEdit && !disableStaging'))
  assert.ok(source.includes('getRowActions={row => inboundRowActions(row, actions)}'))
  assert.ok(source.includes('if (canStage && row.editable'))
  assert.ok(source.includes("return !row.editable ? { key: 'info'"))
  assert.ok(source.includes('if (!canStage || !currentRevision || modalOpen) return []'))
  assert.ok(source.includes('currentRevision={snapshot.revision === sourceRevision} modalOpen={!!editing}'))
  assert.ok(source.includes('toolbarActions={canStage ?'))
  assert.ok(source.includes("canEdit ? tr('inboundInspectDescription') : tr('nativeNoAccess')"))
})

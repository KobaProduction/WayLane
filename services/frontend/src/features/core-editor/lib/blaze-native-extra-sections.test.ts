import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  EMPTY_BLAZE_DOCUMENT_CHANGES, blazeEditorDocumentPayload, hasBlazeDocumentChanges,
  stageBlazeDns, stageBlazeGroup, stageBlazeRule,
} from './blaze-document-draft'
import { BLAZE_CORE_SECTION_NAV, XRAY_CORE_SECTION_NAV } from './core-section-nav'

test('native DNS and complex matching rules share Preview/Save without changing unrelated drafts', () => {
  const dns = { operation: 'listener_dns_set' as const, name: 'local-socks',
    servers: ['udp://1.1.1.1:53', 'udp://[2606:4700:4700::1111]:53'] }
  const rule = { operation: 'native_rule_add' as const, name: 'local-socks',
    kind: 'ip_cidr' as const, values: ['10.0.0.0/8'],
    action: 'allow' as const, destination: 'vpn-egress' }
  const first = stageBlazeDns(EMPTY_BLAZE_DOCUMENT_CHANGES, dns)
  const second = stageBlazeRule(first, rule)
  const updated = stageBlazeDns(second, { operation: 'listener_dns_remove', name: 'other-socks' })
  assert.equal(hasBlazeDocumentChanges(updated), true)
  assert.deepEqual(blazeEditorDocumentPayload(2, null, updated, null).dns_changes,
    [dns, { operation: 'listener_dns_remove', name: 'other-socks' }])
  assert.deepEqual(blazeEditorDocumentPayload(2, null, updated, null).rule_changes, [rule])
  assert.deepEqual(blazeEditorDocumentPayload(2, null, updated, null).inbound_changes, [])
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.dns['local-socks'], undefined)
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.ruleChanges.length, 0)
})

test('URL-test groups use the same staged policy with explicit write-only probes', () => {
  const urlTest = { name: 'vpn-egress', strategy: 'url-test' as const, default: null,
    url: 'https://probe.example.org/generate_204', interval: 300, timeout: 5000,
    tolerance: 50, lazy: true }
  const staged = stageBlazeGroup(EMPTY_BLAZE_DOCUMENT_CHANGES, urlTest,
    { strategy: 'round-robin', default: null })
  assert.equal(hasBlazeDocumentChanges(staged), true)
  assert.deepEqual(blazeEditorDocumentPayload(5, null, staged, null).group_policies, [urlTest])
  const removed = stageBlazeGroup(staged, { name: 'vpn-egress', strategy: 'round-robin',
    default: null }, { strategy: 'round-robin', default: null })
  assert.equal(hasBlazeDocumentChanges(removed), false)
})

test('native matching rules stage edits, safe retargets, ordering and fallback in one Draft', () => {
  const name = 'staged-inbound'
  const edit = { operation: 'native_rule_replace' as const, name, index: 0,
    kind: 'ip_cidr' as const, values: ['10.0.0.0/8'],
    action: 'block' as const, destination: null }
  const route = { operation: 'native_rule_retarget' as const, name, index: 1,
    action: 'allow' as const, destination: 'DIRECT', no_resolve: true }
  const move = { operation: 'native_rule_move' as const, name, index: 1, to_index: 0 }
  const fallback = { operation: 'native_rule_fallback' as const, name, destination: 'vpn-egress' }
  const steps = [edit, route, move, fallback]
  const staged = steps.reduce((draft, change) => stageBlazeRule(draft, change),
    EMPTY_BLAZE_DOCUMENT_CHANGES)
  const payload = blazeEditorDocumentPayload(4, null, staged, null)
  assert.deepEqual(payload.rule_changes, steps)
  assert.equal(payload.expected_revision, 4)
  assert.equal(hasBlazeDocumentChanges(staged), true)
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.ruleChanges.length, 0)
})

test('URL-test partial policy updates retain existing protected probe URL', () => {
  const partial = { name: 'vpn-egress', strategy: 'url-test' as const,
    default: null, timeout: 9000 }
  const staged = stageBlazeGroup(EMPTY_BLAZE_DOCUMENT_CHANGES, partial,
    { strategy: 'url-test', default: null })
  assert.deepEqual(blazeEditorDocumentPayload(7, null, staged, null).group_policies, [partial])
  assert.equal('url' in partial, false)
})

test('DNS uses native BlazeCore adapter without replacing Xray DNS sections or duplicating editor workspace', () => {
  assert.ok(BLAZE_CORE_SECTION_NAV.some(section => section.id === 'dns'))
  assert.ok(XRAY_CORE_SECTION_NAV.some(section => section.id === 'dns'))
  const route = readFileSync('src/features/core-editor/ui/blaze/blazecore-editor-adapter.tsx', 'utf8')
  const dnsUi = readFileSync('src/features/core-editor/ui/blaze/blazecore-dns-section.tsx', 'utf8')
  const ruleUi = readFileSync('src/features/core-editor/ui/blaze/blazecore-native-rules-section.tsx', 'utf8')
  const routing = readFileSync('src/features/core-editor/ui/blaze/blazecore-routing-section.tsx', 'utf8')
  const outbounds = readFileSync('src/features/core-editor/ui/blaze/blazecore-outbounds-section.tsx', 'utf8')
  assert.ok(route.includes('onStageDns={stageDns}'))
  assert.ok(route.includes('onStageRule={stageRule}'))
  assert.ok(route.includes('draftRules={verified?.routing_rules ?? visualPreview?.routing_rules ?? null}'))
  assert.ok(dnsUi.includes('<CoreEditorFormDialog'))
  assert.ok(dnsUi.includes('onStageDns(change)'))
  assert.ok(ruleUi.includes('onStageRule(change)'))
  for (const operation of ['native_rule_retarget', 'native_rule_replace',
    'native_rule_move', 'native_rule_fallback']) assert.ok(ruleUi.includes(operation))
  assert.ok(routing.includes('<BlazeCoreNativeRulesSection'))
  assert.ok(outbounds.includes("value=\"url-test\""))
  assert.ok(outbounds.includes('nativeProbeWriteOnly'))
  assert.ok(outbounds.includes("onCreateTemplate('url-test')"))
  assert.ok(outbounds.includes("onCreateTemplate('round-robin')"))
  const state = readFileSync('src/features/core-editor/model/blaze/use-blaze-editor-state.ts', 'utf8')
  assert.ok(state.includes("item.operation === 'wireguard_create'"))
  assert.ok(routing.includes('!savedRoute && !draftGraph'))
  assert.ok(!dnsUi.includes('encrypted_native_config'))
  assert.ok(!ruleUi.includes('encrypted_native_config'))
})

test('native DNS, URL-test and safe routing UI have all supported locale strings', () => {
  const copy = (language: string) => JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.blaze
  const required = ['nativeDnsTitle', 'nativeDnsEditTitle', 'nativeDnsWriteOnly', 'nativeDnsServers',
    'nativeDnsReadOnly', 'nativeProbeWriteOnly', 'nativeProbeUrl', 'nativeProbeInterval',
    'nativeProbeTimeout', 'nativeProbeTolerance', 'nativeProbeLazy',
    'nativeProbeKeep', 'nativeProbeEnabled', 'nativeProbeDisabled',
    'egressAdvancedRoundRobin', 'egressAdvancedUrlTest', 'nativeRulesTitle',
    'nativeRulesReadOnly', 'nativeRuleMatches', 'nativeRuleOrderHint',
    'nativeRuleEdit', 'nativeRuleMoveUp', 'nativeRuleMoveDown', 'nativeRuleNoResolve',
    'nativeRuleRetargetHint', 'nativeRuleFallback', 'nativeRuleFallbackHint', 'nativeRuleKind_ip_cidr',
    'nativeRuleKind_domain_keyword', 'nativeRuleKind_any_destination']
  for (const language of ['ru', 'en', 'fa', 'zh']) {
    const labels = copy(language)
    for (const key of required) assert.ok(labels[key]?.trim(), `${language}: ${key}`)
    for (const key of ['nativeDnsEditTitle', 'nativeRuleEditTitle']) {
      assert.ok(labels[key].includes('{{name}}'), `${language}: ${key} requires name interpolation`)
    }
  }
})

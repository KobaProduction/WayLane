import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const readBlaze = (name: string) =>
  readFileSync(`src/features/core-editor/ui/blaze/${name}`, 'utf8')

test('Native Anti-DPI editor stages typed operations into the shared document Draft', () => {
  const outbounds = readBlaze('blazecore-outbounds-section.tsx')
  const editor = readBlaze('blazecore-anti-dpi-section.tsx')
  assert.ok(outbounds.includes('<BlazeCoreAntiDpiSection'))
  assert.ok(outbounds.includes('antiDpiDirty'))
  assert.ok(outbounds.includes('draftOverview={draftAntiDpi}'))
  assert.ok(outbounds.includes('onStage={onStageAntiDpi}'))
  assert.ok(editor.includes('/anti-dpi'))
  assert.ok(editor.includes('onStage(change)'))
  assert.ok(editor.includes("operation: 'anti_dpi_profile_create'"))
  assert.ok(editor.includes("operation: 'anti_dpi_profile_update'"))
  assert.ok(editor.includes("operation: 'anti_dpi_profile_remove'"))
  assert.ok(editor.includes("operation: 'anti_dpi_direct_create'"))
  assert.ok(editor.includes("operation: 'anti_dpi_direct_update'"))
  assert.ok(editor.includes("operation: 'anti_dpi_automatic_set'"))
  assert.ok(editor.includes("operation: 'anti_dpi_automatic_remove'"))
  assert.ok(!editor.includes('expected_revision: revision'))
  assert.ok(editor.includes('antiDpiAutomatic'))
  assert.ok(editor.includes('overview.automatic.map(item =>'))
  const routing = readBlaze('blazecore-routing-section.tsx')
  assert.ok(routing.includes('routeAntiDpiDescription'))
  assert.ok(routing.includes('routeAntiDpiAuto'))
  assert.ok(editor.includes('antiDpiConfiguredAutomatic'))
  assert.ok(editor.includes("setDeleteTarget({ kind: 'automatic', name: item.inbound })"))
  assert.ok(editor.includes('antiDpiManual'))
  assert.ok(editor.includes('buildManualBinding'))
  assert.ok(editor.includes('parseManualBinding'))
  assert.ok(editor.includes("operation: 'anti_dpi_direct_update'"))
  assert.ok(editor.includes('profileOptions'))
  assert.ok(editor.includes('BlazeCoreAntiDpiProfileOptions'))
  assert.ok(editor.includes('onDraftChange={handleProfileDraftChange}'))
  assert.ok(!editor.includes('<Textarea'))
  const options = readBlaze('anti-dpi-profile-options.tsx')
  assert.ok(options.includes('onDraftChange()'))
  assert.ok(options.includes('parseAntiDpiListDraft'))
  assert.ok(options.includes('draftText.current'))
  assert.ok(options.includes('pendingValue.current'))
  assert.ok(options.includes('invalidDraft.current'))
  for (const strategy of [
    'tls_record_split', 'tls_client_hello_coalesce', 'tls_client_hello_record_version',
    'quic_initial_repeat', 'quic_initial_reorder', 'discord_discovery_repeat',
    'dtls_client_hello_repeat', 'stun_binding_repeat', 'udp_initial_repeat',
    'wireguard_initiation_repeat', 'tcp_write_split', 'tcp_hostname_split',
    'tcp_client_hello_chunk', 'http_host_case', 'tcp_pipeline',
  ]) assert.ok(options.includes(`case '${strategy}'`) || options.includes(`strategy === '${strategy}'`), strategy)
  for (const field of [
    'record_split_offsets', 'sni_split', 'client_hello_chunk_bytes', 'record_version',
    'first_write_bytes', 'additional_write_boundaries', 'inter_write_delays_ms',
    'points', 'write_offsets', 'host_spelling', 'host_padding_bytes',
    'hold_ms', 'max_initial_datagrams', 'initial_order', 'repeat_window_ms',
    'repeat_copies', 'repeat_delay_ms', 'max_repeat_payload_bytes', 'repeat_hop_limit',
    'repeat_after_cookie',
  ]) assert.ok(options.includes(field), field)
  assert.ok(editor.includes('autoProfiles.length >= 4'))
  assert.ok(readFileSync('src/features/core-editor/model/blaze/runtime-snapshots.ts', 'utf8').includes('requires_manual_node_apply: true'))
  assert.ok(!editor.includes('encrypted_native_config'))
  assert.ok(!editor.includes('/api/node-registry/'))
})

test('Anti-DPI settings and source limits are translated in all supported editor locales', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const source = readFileSync(`public/statics/locales/${language}.json`, 'utf8')
    const blaze = (JSON.parse(source) as { coreEditor: { blaze: Record<string, string> } }).coreEditor.blaze
    assert.ok(!blaze.antiDpiOptions.includes('JSON'), language + ': typed options title')
    assert.ok(!blaze.antiDpiOptionsHint.includes('JSON'), language + ': typed options hint')
    for (const key of [
      'antiDpiTitle', 'antiDpiDescription', 'antiDpiProfiles', 'antiDpiStrategy',
      'antiDpiOptions', 'antiDpiManual', 'antiDpiAutomatic', 'antiDpiProbeTarget',
      'antiDpiAutoCandidates', 'antiDpiFallback', 'antiDpiSaveAutomatic', 'antiDpiApplyWarning',
      'antiDpiConfiguredAutomatic', 'antiDpiEditDirect', 'antiDpiUpdateDirect',
      'antiDpiProtocolRules', 'antiDpiActionPass', 'antiDpiActionReject',
      'antiDpiUnmatched', 'antiDpiManualReadOnly',
      'routeAntiDpiAuto', 'routeAntiDpiTitle', 'routeAntiDpiDescription',
      'antiDpiDeleteDescription', 'antiDpiFailed',
      'antiDpiOptionDefault', 'antiDpiListNumbersHint', 'antiDpiListMarkersHint', 'antiDpiFieldInvalid', 'antiDpiNoParameters',
      'antiDpiPipelinePrepare', 'antiDpiPipelineWrite',
      'antiDpiOption_record_split_offsets', 'antiDpiOption_sni_split',
      'antiDpiOption_client_hello_chunk_bytes', 'antiDpiOption_record_version',
      'antiDpiOption_first_write_bytes', 'antiDpiOption_additional_write_boundaries',
      'antiDpiOption_inter_write_delay_ms', 'antiDpiOption_inter_write_delays_ms',
      'antiDpiOption_points', 'antiDpiOption_write_offsets', 'antiDpiOption_chunk_bytes',
      'antiDpiOption_host_spelling', 'antiDpiOption_mix_domain_case',
      'antiDpiOption_trim_host_ows', 'antiDpiOption_move_host_space_to_user_agent',
      'antiDpiOption_host_trailing_dot', 'antiDpiOption_host_trailing_tab',
      'antiDpiOption_host_padding_bytes', 'antiDpiOption_hold_ms',
      'antiDpiOption_max_initial_datagrams', 'antiDpiOption_initial_order',
      'antiDpiOption_inter_send_delay_ms', 'antiDpiOption_repeat_window_ms',
      'antiDpiOption_repeat_copies', 'antiDpiOption_repeat_delay_ms',
      'antiDpiOption_max_repeat_payload_bytes', 'antiDpiOption_repeat_hop_limit',
      'antiDpiOption_repeat_after_cookie', 'antiDpiOption_prepare', 'antiDpiOption_write_step',
      'antiDpiValue_tls10', 'antiDpiValue_tls12',
      'antiDpiStrategy_http_host_case', 'antiDpiStrategy_tcp_client_hello_chunk',
      'antiDpiStrategy_tcp_hostname_split', 'antiDpiStrategy_tcp_pipeline',
      'antiDpiStrategy_tcp_write_split', 'antiDpiStrategy_tls_client_hello_coalesce',
      'antiDpiStrategy_tls_client_hello_record_version', 'antiDpiStrategy_tls_record_split',
      'antiDpiStrategy_discord_discovery_repeat', 'antiDpiStrategy_dtls_client_hello_repeat',
      'antiDpiStrategy_quic_initial_reorder', 'antiDpiStrategy_quic_initial_repeat',
      'antiDpiStrategy_stun_binding_repeat', 'antiDpiStrategy_udp_initial_repeat',
      'antiDpiStrategy_wireguard_initiation_repeat',
    ]) {
      assert.ok(blaze[key], `${language}: ${key}`)
    }
  }
})

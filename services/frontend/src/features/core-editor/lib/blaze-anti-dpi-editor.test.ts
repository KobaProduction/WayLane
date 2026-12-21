import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Anti-DPI settings and source limits are translated in all supported editor locales', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const source = readFileSync(`public/statics/locales/${language}.json`, 'utf8')
    const blaze = (JSON.parse(source) as { coreEditor: { blaze: Record<string, string> } }).coreEditor.blaze
    assert.equal(blaze.antiDpiTitle, 'Anti-DPI', language)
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

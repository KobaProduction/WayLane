import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAntiDpiListDraft, validateAntiDpiList, validateAntiDpiStrategyOptions } from './blaze-anti-dpi-validation'

test('list drafts preserve incomplete tokens until a complete valid list is entered', () => {
  assert.equal(parseAntiDpiListDraft('', 'record_split_offsets', true, 1, 16383, 8), undefined)
  assert.equal(parseAntiDpiListDraft('4,', 'record_split_offsets', true, 1, 16383, 8), null)
  assert.equal(parseAntiDpiListDraft('4,,12', 'record_split_offsets', true, 1, 16383, 8), null)
  assert.equal(parseAntiDpiListDraft(', ,', 'record_split_offsets', true, 1, 16383, 8), null)
  assert.deepEqual(parseAntiDpiListDraft('4, 12', 'record_split_offsets', true, 1, 16383, 8), [4, 12])
  assert.deepEqual(parseAntiDpiListDraft('middle, dns_label_start:1', 'points', false, 1, 63, 8),
    ['middle', 'dns_label_start:1'])
})

test('TLS record boundaries are strictly increasing and share the native eight-boundary budget', () => {
  assert.equal(validateAntiDpiList('record_split_offsets', ['4', '12', '24'], true, 1, 16383, 8), true)
  assert.equal(validateAntiDpiList('record_split_offsets', ['12', '4'], true, 1, 16383, 8), false)
  assert.equal(validateAntiDpiList('record_split_offsets', ['4', '4'], true, 1, 16383, 8), false)
  assert.equal(validateAntiDpiList('record_split_offsets', ['16384'], true, 1, 16383, 8), false)
  assert.equal(validateAntiDpiList('sni_split', ['start+1', 'dns_label_middle:2-1'], false, 1, 63, 8), true)
  assert.equal(validateAntiDpiList('sni_split', ['http_method_end'], false, 1, 63, 8), false)
  assert.equal(validateAntiDpiList('sni_split', ['start', 'start'], false, 1, 63, 8), false)
})

test('TCP hostname markers follow the native named and parameterized marker grammar', () => {
  assert.equal(validateAntiDpiList('points', [
    'tls_extension_start:43+1', 'dns_label_middle:2-1', 'http_host_header_start',
  ], false, 1, 63, 8), true)
  assert.equal(validateAntiDpiList('points', ['start+01'], false, 1, 63, 8), true)
  for (const invalid of ['unknown_marker', 'dns_label_start:0', 'dns_label_end:128',
    'tls_extension_start:65536', 'middle+0', 'middle+65536']) {
    assert.equal(validateAntiDpiList('points', [invalid], false, 1, 63, 8), false, invalid)
  }
  assert.equal(validateAntiDpiList('points', ['middle', 'middle'], false, 1, 63, 8), false)
  assert.equal(validateAntiDpiList('points', ['dns_label_start:01', 'dns_label_start:1'], false, 1, 63, 8), false)
  assert.equal(validateAntiDpiList('points', ['start+01', 'start+1'], false, 1, 63, 8), false)
})

test('TCP write boundaries remain ordered and after the first write', () => {
  assert.equal(validateAntiDpiList('additional_write_boundaries', ['64', '128'], true, 1, 65535, 7,
    undefined, 32), true)
  assert.equal(validateAntiDpiList('additional_write_boundaries', ['32', '64'], true, 1, 65535, 7,
    undefined, 32), false)
  assert.equal(validateAntiDpiList('additional_write_boundaries', ['128', '64'], true, 1, 65535, 7,
    undefined, 32), false)
})

test('QUIC Initial send order must be a complete permutation of the configured datagram count', () => {
  assert.equal(validateAntiDpiList('initial_order', ['3', '1', '2'], true, 1, 4, 4, 3), true)
  assert.equal(validateAntiDpiList('initial_order', ['1', '2'], true, 1, 4, 4, 3), false)
  assert.equal(validateAntiDpiList('initial_order', ['1', '1', '2'], true, 1, 4, 4, 3), false)
  assert.equal(validateAntiDpiList('initial_order', ['1', '2', '4'], true, 1, 4, 4, 3), false)
})

test('HTTP Host and TCP pipeline require a complete, non-conflicting native plan', () => {
  assert.equal(validateAntiDpiStrategyOptions('tls_record_split', {
    client_hello_chunk_bytes: 64, record_split_offsets: [4],
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tls_record_split', {
    record_split_offsets: [4, 8, 12, 16, 20, 24, 28, 32], sni_split: ['middle'],
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_hostname_split', { points: 'middle' }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_hostname_split', {
    write_offsets: [1, 2, 3, 4, 5, 6, 7],
  }), true)
  assert.equal(validateAntiDpiStrategyOptions('tcp_hostname_split', {
    write_offsets: [1, 2, 3, 4, 5, 6, 7, 8],
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_write_split', {
    inter_write_delay_ms: 10, inter_write_delays_ms: [10],
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_hostname_split', {
    inter_write_delay_ms: 10, inter_write_delays_ms: [10],
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_hostname_split', {
    points: ['start', 'middle', 'end', 'tls_client_hello_start', 'tls_client_hello_end',
      'tls_cipher_suites_start', 'tls_extensions_start', 'sni_extension_data_start'],
    write_offsets: [32],
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('http_host_case', {}), false)
  assert.equal(validateAntiDpiStrategyOptions('http_host_case', { host_spelling: 'Host' }), true)
  assert.equal(validateAntiDpiStrategyOptions('http_host_case', { host_spelling: 'HOST' }), true)
  assert.equal(validateAntiDpiStrategyOptions('http_host_case', { host_spelling: 'H0ST' }), false)
  assert.equal(validateAntiDpiStrategyOptions('http_host_case', { host_padding_bytes: 2049 }), false)
  assert.equal(validateAntiDpiStrategyOptions('http_host_case', {
    trim_host_ows: true, move_host_space_to_user_agent: true,
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_write_split', {
    first_write_bytes: 32, additional_write_boundaries: [16],
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_write_split', {
    first_write_bytes: 32, additional_write_boundaries: [64, 128],
  }), true)
  assert.equal(validateAntiDpiStrategyOptions('tcp_pipeline', {}), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_pipeline', {
    prepare: { strategy: 'http_host_case' },
    tcp_write_split: { first_write_bytes: 32 },
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_pipeline', {
    prepare: { strategy: 'http_host_case', host_spelling: 'Host' },
    tcp_write_split: { first_write_bytes: 32 },
  }), true)
  assert.equal(validateAntiDpiStrategyOptions('tcp_pipeline', {
    prepare: { strategy: 'tls_record_split', record_split_offsets: [4] },
    tcp_write_split: { first_write_bytes: 32 },
    tcp_hostname_split: { points: ['middle'] },
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_pipeline', {
    prepare: { strategy: 'tls_record_split', record_split_offsets: [4] },
    tcp_write_split: { first_write_bytes: 32, additional_write_boundaries: [16] },
  }), false)
  assert.equal(validateAntiDpiStrategyOptions('tcp_pipeline', {
    prepare: { strategy: 'tls_record_split', record_split_offsets: [4] },
    tcp_write_split: { first_write_bytes: 32, additional_write_boundaries: [64] },
  }), true)
  assert.equal(validateAntiDpiStrategyOptions('tcp_pipeline', {
    prepare: { strategy: 'tls_record_split', record_split_offsets: [4] },
    tcp_hostname_split: { points: 'middle' },
  }), false)
})

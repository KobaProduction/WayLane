import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { FormProvider, useForm } from 'react-hook-form'

import { TcpLayersForm, UdpLayersForm, visibleUdpMaskTypes } from './xray-stream-finalmask-layers'
import { QuicParamsForm } from './xray-stream-finalmask-quic'
import { hasFinalmaskContent, pruneFinalmask } from './xray-stream-finalmask-state'

const i18n = createInstance()
await i18n.init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { translation: {} } },
  react: { useSuspense: false },
})

test('FinalMask pruning migrates legacy fragments without erasing future fields inside supported payloads', () => {
  const unknownTcp = { type: 'future-tcp-mask', settings: { arbitraryJson: { enabled: false } } }
  const udpLayer = { type: 'udphop', settings: { mode: 'future-mode', future: { tag: 'local-fixture' } } }
  const fragmentSettings = { length: '16-32', delay: '3', interval: 'legacy', ext: { opaque: true } }
  const value = {
    tcp: [
      { type: 'fragment', settings: fragmentSettings },
      unknownTcp,
    ],
    udp: [udpLayer],
    quicParams: {
      debug: false, maxIncomingStreams: 0, nullField: null, emptyField: '',
      udpHop: { ports: '4000', interval: '30', extra: 'unused legacy key' },
      future: { retained: true },
    },
  }

  assert.equal(hasFinalmaskContent(value), true)
  assert.deepEqual(pruneFinalmask(value), {
    tcp: [
      { type: 'fragment', settings: { lengths: ['16-32'], delays: ['3'], ext: { opaque: true } } },
      unknownTcp,
    ],
    udp: [udpLayer],
    quicParams: { debug: false, maxIncomingStreams: 0, udpHop: { ports: '4000', interval: '30' }, future: { retained: true } },
  })
  assert.equal(fragmentSettings.length, '16-32')
  assert.equal(pruneFinalmask({ tcp: [], udp: [], quicParams: { empty: '' } }), undefined)
})

test('client-only UDP hop is not offered for a new server mask but an existing selection stays visible', () => {
  assert.deepEqual(visibleUdpMaskTypes('realm', false), [
    'mkcp-legacy', 'realm', 'xdns', 'xicmp', 'salamander', 'noise', 'sudoku', 'header-custom',
  ])
  const fullList = ['mkcp-legacy', 'realm', 'udphop', 'xdns', 'xicmp', 'salamander', 'noise', 'sudoku', 'header-custom']
  assert.deepEqual(visibleUdpMaskTypes('udphop', false), fullList)
  assert.deepEqual(visibleUdpMaskTypes(undefined, true), fullList)
})

function FinalmaskFixture({ mode }: { mode: 'tcp' | 'udp' | 'quic' }) {
  const form = useForm<any>({
    defaultValues: {
      tcp: [{ type: 'fragment', settings: { packets: 'tlshello', lengths: [16], delays: ['2'] } }],
      udp: [{ type: 'udphop', settings: { mode: 'future-mode', interval: '32', remoteIPs: ['192.0.2.1'], remotePorts: '4200' } }],
      quicParams: { maxIncomingStreams: 8, maxIdleTimeout: 45, keepAlivePeriod: 2 },
    },
  })
  return (
    <I18nextProvider i18n={i18n}>
      <FormProvider {...form}>
        {mode === 'tcp' && <TcpLayersForm form={form} />}
        {mode === 'udp' && <UdpLayersForm form={form} allowClientOnlyMasks={false} />}
        {mode === 'quic' && <QuicParamsForm form={form} />}
      </FormProvider>
    </I18nextProvider>
  )
}

test('mode views retain names, populated values and numeric limits on the actual inputs', () => {
  const tcp = renderToStaticMarkup(<FinalmaskFixture mode="tcp" />)
  assert.match(tcp, /Add TCP Layer/)
  assert.match(tcp, /name="tcp\.0\.settings\.packets"/)
  assert.match(tcp, /value="tlshello"/)
  assert.match(tcp, />16<\/span>/)

  const udp = renderToStaticMarkup(<FinalmaskFixture mode="udp" />)
  assert.match(udp, /Add UDP Layer/)
  assert.match(udp, /name="udp\.0\.settings\.remotePorts"/)
  assert.match(udp, /value="4200"/)
  assert.match(udp, />192\.0\.2\.1<\/span>/)

  const quic = renderToStaticMarkup(<FinalmaskFixture mode="quic" />)
  assert.match(quic, /min="8"[^>]+name="quicParams\.maxIncomingStreams"/)
  assert.match(quic, /min="4" max="120"[^>]+name="quicParams\.maxIdleTimeout"/)
  assert.match(quic, /min="2" max="60"[^>]+name="quicParams\.keepAlivePeriod"/)
})

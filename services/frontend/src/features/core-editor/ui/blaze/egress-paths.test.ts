import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BlazeCoreEgressPaths } from './blazecore-egress-paths'

test('A single hop allows insertion on both sides but cannot be moved or removed', () => {
  const render = (hops: string[][]) => renderToStaticMarkup(createElement(BlazeCoreEgressPaths, {
    group: { name: 'vpn', paths: [{ member: 'entry', hops }], members: ['entry'], protocols: [],
      strategy: 'round-robin', editable_policy: true, default: null },
    supportedProtocols: ['wireguard'], maxHops: 2,
    onInsertHop: () => assert.fail(), onMoveHop: () => assert.fail(), onRemoveHop: () => assert.fail(),
  }))
  const single = render([['wireguard']])
  assert.match(single, /egressInsertHop · entry · 1/)
  assert.match(single, /egressInsertHop · entry · 2/)
  assert.doesNotMatch(single, /egressHopRemove|egressMoveUp|egressMoveDown/)
  const full = render([['wireguard'], ['reality', 'vless']])
  assert.match(full, /egressHopRemove · entry · 2/)
  assert.doesNotMatch(full, /egressInsertHop/)
})

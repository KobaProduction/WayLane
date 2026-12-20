import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tlsRotationNotice } from './tls-rotation-notice'

test('zero queued does not hide bound and deferred nodes', () => {
  const text = tlsRotationNotice({
    revision: 3, agent_count: 0, bound_agent_count: 2, deferred_agent_count: 2,
    dependent_block_count: 1,
  })
  assert.match(text, /В очереди на обновление ядер — 0/)
  assert.match(text, /Отложено — 2/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tlsRotationNotice } from './tls-rotation-notice'

test('zero queued does not hide bound and deferred nodes', () => {
  const text = tlsRotationNotice({
    revision: 3, agent_count: 0, bound_agent_count: 2, deferred_agent_count: 2,
    dependent_block_count: 1, dependent_blocks_runtime_state: 'not_queued',
  })
  assert.match(text, /Привязано узлов: 2; в очереди: 0; отложено: 2/)
  assert.match(text, /Их применение не поставлено в очередь/)
  assert.doesNotMatch(text, /Нет привязок/)
})

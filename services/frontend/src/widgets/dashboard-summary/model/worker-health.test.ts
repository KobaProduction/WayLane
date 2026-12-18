import { expect, test } from 'bun:test'
import { normalizeWorkerStatus, workerSummaryStatus, workerStatusLabels } from './worker-health'

const summary = (scheduler?: string | null, node?: string | null, failed = false) =>
  workerSummaryStatus(normalizeWorkerStatus(scheduler), normalizeWorkerStatus(node), failed)

test('disabled and partly active are not shown as healthy', () => {
  expect(summary('disabled', 'disabled')).toBe('disabled')
  for (const [scheduler, node] of [['disabled', 'ok'], ['healthy', 'disabled']]) {
    expect(summary(scheduler, node)).toBe('partial')
    expect(workerStatusLabels[summary(scheduler, node)].variant).not.toBe('green')
  }
})

test('incomplete or unrecognized observations cannot default to healthy', () => {
  expect(summary()).toBe('unknown')
  expect(summary('ok')).toBe('unknown')
  expect(summary('disabled', null)).toBe('unknown')
  expect(summary('UP NEXT', 'running')).toBe('unknown')
  expect(summary('constructor', 'available')).toBe('unknown')
})

test('a refresh failure overrides cached healthy values, which can recover on the next verified response', () => {
  expect(summary('ok', 'healthy', true)).toBe('unavailable')
  expect(summary('warning', 'down')).toBe('error')
  expect(summary(undefined, 'unavailable')).toBe('unavailable')
  expect(summary(' OK ', 'available')).toBe('healthy')
})

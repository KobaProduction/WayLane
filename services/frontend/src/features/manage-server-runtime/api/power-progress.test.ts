import { expect, test } from 'bun:test'
import { powerStage } from './power-progress'

test('power progress only accepts matching core, generation and known states', () => {
  const target = { engine: 'blazecore', expected_generation: 9 }
  const event = { engine: 'blazecore', generation: 9, stage: 'checking_state' }
  expect(powerStage(event, target)).toBe('checking_state')
  expect(powerStage({ ...event, stage: 'changed' }, target)).toBe('changed')
  expect(powerStage({ ...event, engine: 'xray' }, target)).toBeUndefined()
  expect(powerStage({ ...event, generation: 10 }, target)).toBeUndefined()
  expect(powerStage({ ...event, stage: 'done' }, target)).toBeUndefined()
})

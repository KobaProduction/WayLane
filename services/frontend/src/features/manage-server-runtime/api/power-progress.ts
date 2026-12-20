import { followRuntime, runtimeStage } from '@/entities/node'

const stages = ['checking', 'restarting', 'stopping', 'starting', 'checking_state'] as const
export type PowerStage = typeof stages[number]
type Target = { engine: string; expected_generation: number }

export function powerStage(value: unknown, target: Target) {
  return runtimeStage(value, { engine: target.engine, generation: target.expected_generation }, stages)
}

export function followPower(base: string, target: Target, report?: (stage: PowerStage) => void) {
  return followRuntime(base, value => {
    const stage = powerStage(value, target)
    if (stage === 'changed') return true
    if (stage) report?.(stage)
    return false
  })
}

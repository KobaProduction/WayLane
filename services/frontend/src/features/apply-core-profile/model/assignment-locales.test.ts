import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const keys = [
  'applyPlan', 'checkedRuntime', 'confirmedRuntime', 'planChanges', 'sendingPlan', 'checkingReceipt',
  'waitingForNode', 'nodeRestored', 'recheckStatus', 'recheckingStatus', 'planHint', 'swapHint',
  'patchHint', 'reloadHint', 'unchangedHint', 'restartRequired', 'checkTimeout', 'statusUnknown',
  'savedAssignment', 'assignmentHint', 'chooseSaved', 'openCoreCatalog', 'uncertain', 'planError',
  'unchanged', 'planGeneration', 'planProfile', 'planRisk', 'acceptRisk', 'closePlan',
  'confirmPlan', 'checkingPlan', 'updateNode', 'unsupportedRuntime', 'legacyProfile', 'nodeApplied', 'nodeUnavailable',
  'restoreProfile', 'runtimeRecovery', 'stalePlan', 'runtimeRejected', 'diff_changed', 'diff_added',
  'diff_removed', 'applyRevision', 'applyRevisionQueued', 'checkRejected', 'selectTarget',
]

test('the verified apply and receipt workflow is translated in all four supported languages', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const path = new URL(`../../../../public/statics/locales/${language}.json`, import.meta.url)
    const messages = JSON.parse(readFileSync(path, 'utf8')).coreEditor.blaze as Record<string, unknown>
    for (const key of keys) {
      const value = messages[key]
      assert(typeof value === 'string' && value.trim().length > 0, `${language}: missing coreEditor.blaze.${key}`)
    }
  }
})

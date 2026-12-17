import type { StreamFormT } from '../../lib/stream-form-contract'
import { blockingStreamFieldIssues, type StreamFieldIssue } from '../../lib/stream-form-fields'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

export { ignoreValidity } from '../../lib/stream-form-contract'

/** Blocking messages listed in the Add/Modify toast. */
const COMMIT_BLOCK_MESSAGES = 6

/**
 * Why the inbound or outbound dialog cannot Add/Modify yet, or `null`: a MASQUE / XDrive input holds text that does
 * not parse (`issues` is then not run), or the kit reports an error those forms own (`blockingStreamFieldIssues`).
 */
export function streamFormsCommitBlock(t: StreamFormT, hasInvalidInputs: boolean, issues: () => readonly StreamFieldIssue[]): { title: string; description?: string } | null {
  if (hasInvalidInputs) return { title: t('coreEditor.streamForms.invalidInputs', { defaultValue: 'Some fields have values that cannot be saved. Fix the ones marked in red.' }) }
  const blockers = blockingStreamFieldIssues(issues())
  if (blockers.length === 0) return null
  return {
    title: t('coreEditor.streamForms.blockingTitle', { defaultValue: 'Fix these MASQUE or XDrive settings first' }),
    description: blockers
      .slice(0, COMMIT_BLOCK_MESSAGES)
      .map(issue => issue.message)
      .join('\n'),
  }
}

/** The Add/Modify guard both dialogs share: `true` when `streamFormsCommitBlock` finds nothing, else an error toast and `false`. */
export function guardStreamFormsCommit(t: StreamFormT, hasInvalidInputs: boolean, issues: () => readonly StreamFieldIssue[]): boolean {
  const block = streamFormsCommitBlock(t, hasInvalidInputs, issues)
  if (!block) return true
  toast.error(block.title, block.description === undefined ? undefined : { description: block.description })
  return false
}

type InvalidFieldListener = (fields: readonly string[]) => void

function useLatestReporter(onInvalidInputsChange: InvalidFieldListener) {
  const callback = useRef(onInvalidInputsChange)
  callback.current = onInvalidInputsChange
  useEffect(() => () => callback.current([]), [callback])
  return callback
}

function useNotifyInvalidFields(callback: { current: InvalidFieldListener }, byField: Record<string, boolean>) {
  const invalidFields = Object.keys(byField).filter(field => byField[field]).sort()
  const invalidKey = JSON.stringify(invalidFields)
  // Mounting with no invalid inputs does not notify the parent.
  const reportedKey = useRef('[]')
  useEffect(() => {
    if (reportedKey.current === invalidKey) return
    reportedKey.current = invalidKey
    callback.current(JSON.parse(invalidKey) as string[])
  }, [invalidKey, callback])
}

/** Stable input reporter; emits sorted fields on change and clears them on unmount. */
export function useInvalidFieldsReporter(onInvalidInputsChange: InvalidFieldListener): (field: string, invalid: boolean) => void {
  const callback = useLatestReporter(onInvalidInputsChange)
  const [invalidByField, setInvalidByField] = useState<Record<string, boolean>>({})
  const report = useCallback((field: string, invalid: boolean) => {
    setInvalidByField(previous => Boolean(previous[field]) === invalid ? previous : { ...previous, [field]: invalid })
  }, [])
  useNotifyInvalidFields(callback, invalidByField)
  return report
}

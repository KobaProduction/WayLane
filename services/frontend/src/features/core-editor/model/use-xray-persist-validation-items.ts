import { useMemo } from 'react'
import { useListCoreBindings } from '@/shared/api/generated'
import { getCoreEditorAdapter, type CoreEditorModelIssue } from '../lib/core-editor-adapters'
import { bindingReadiness, verifiedBindings } from '../lib/xray-persist-bindings'
import { useCoreEditorStore } from './core-editor-store'

export function useXrayPersistValidation() {
  const hydrated = useCoreEditorStore(s => s.hydrated)
  const kind = useCoreEditorStore(s => s.kind)
  const profile = useCoreEditorStore(s => s.xrayProfile)
  const coreId = useCoreEditorStore(s => s.coreId)
  const enabled = hydrated && kind === 'xray' && !!profile
  const query = useListCoreBindings({ query: { enabled: enabled && coreId !== null } })
  const readiness = enabled ? bindingReadiness(coreId, query) : 'ready'
  const bindings = useMemo(() => readiness === 'ready' && enabled ? verifiedBindings(query.data, coreId) : [],
    [readiness, enabled, query.data, coreId])

  const items = useMemo((): CoreEditorModelIssue[] => {
    if (!enabled || !profile || readiness !== 'ready') return []
    const result = getCoreEditorAdapter('xray').validateDocument(profile, { presetBindings: bindings })
    return result.status === 'invalid' ? result.issues : []
  }, [enabled, profile, readiness, bindings])

  return { readiness, items, bindings, refetchBindings: query.refetch }
}

/** Dialogs use the same verified diagnostics without blocking entry into a form. */
export function useXrayPersistValidationItems() {
  return useXrayPersistValidation().items
}

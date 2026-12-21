import { useMemo } from 'react'
import { Button } from '@/shared/ui/button'
import { blazeEditorDocumentPayload } from '../../lib/blaze-document-draft'
import type { useBlazeEditorState } from '../../model/blaze/use-blaze-editor-state'
import { useJsonDocument } from '../../model/use-json-document'
import { ResolvedPreview } from '../shared/configuration-preview'

type BlazeState = ReturnType<typeof useBlazeEditorState>
const empty = { version: 1, inbounds: {}, outbounds: {}, routing: {} }

function useSource(state: BlazeState) {
  const { url, saved, tab, visualPreview, creating, stagedDirty, owner, changes } = state
  const revision = saved?.revision ?? null
  const active = tab === 'advanced' && !!saved
  const body = useMemo(() => revision ? blazeEditorDocumentPayload(revision, null, changes) : undefined, [revision, changes])
  const local = !owner && visualPreview ? visualPreview.document : creating && !stagedDirty ? empty : undefined
  const path = owner ? '/editor-document/json' : '/protected-json'
  const result = useJsonDocument({
    url: active && !local ? url + path : '', revision, body: owner ? body : undefined, onConflict: state.setRevisionConflict,
  })
  const source = local ?? (result.stale ? undefined : result.document)
  return { result, active, revision, body, source }
}

export function useBlazeJson(state: BlazeState) {
  const { url, canEdit, stageJson, t, owner } = state
  const { result, active, revision, body, source } = useSource(state)
  if (!active || !revision) return undefined
  const endpoint = url + '/editor-document/' + (owner ? 'json' : 'preview') + '?render=true'
  return {
    source, plaintext: owner, conflict: state.revisionConflict,
    stage: canEdit ? stageJson : undefined,
    preview: <ResolvedPreview url={endpoint} revision={revision} body={body} plaintext={owner} onConflict={state.setRevisionConflict} />,
    fallback: result.stale ? null : !result.loading
      ? <div role="alert" className="space-y-2">
        <p>{t('coreEditor.blaze.pageLoadError')}</p>
        <Button variant="outline" onClick={result.retry}>{t('retry')}</Button>
      </div>
      : <p role="status">{t('coreEditor.blaze.pageLoading')}</p>,
  }
}

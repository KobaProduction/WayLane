
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { emptyProjection, portableTemplate, protectedFile, readProtectedFile } from '../lib/blaze-protected-file'
import { getCoreEditorAdapter } from '../lib/core-editor-adapters'
import type { NativeTemplateEditorProps } from './blaze-native-template-contract'

const blazeModelAdapter = getCoreEditorAdapter('blazecore')
type Translate = (key: string) => string
type RevisionRef = { current: number }

function eligibleForNativeImport({ canEdit, configId, protectedSnapshot, protectedDraft }: NativeTemplateEditorProps) {
  return canEdit && configId === 'new' && protectedSnapshot !== null && protectedSnapshot.text === '[]' && protectedDraft === emptyProjection
}

async function importNativeDocument({ props, setPending, fileRead, tr }: FileImport, file: File) {
  if (!eligibleForNativeImport(props)) {
    toast.error(tr('nativeImportNew'))
    return
  }
  const current = ++fileRead.current
  try {
    if (file.size > 256 * 1024) throw Error()
    const parsed = blazeModelAdapter.parseDocument(JSON.parse(await file.text()))
    if (current !== fileRead.current) return
    if (!parsed.ok || JSON.stringify(parsed.model).includes('$waylane_protected')) throw Error()
    setPending(true)
    await props.onStageEntryChange({ operation: 'import_document', document: parsed.model })
  } catch { toast.error(tr('fileRejected')) }
  finally { setPending(false) }
}

interface FileImport {
  props: NativeTemplateEditorProps
  setPending: (pending: boolean) => void
  fileRead: RevisionRef
  tr: Translate
}

async function importProjectionDocument({ props, fileRead, tr }: FileImport, protectedDirty: boolean, file: File) {
  const { canEdit, protectedSnapshot, revision, configId, onProtectedDraftChange } = props
    if (!canEdit || protectedSnapshot?.revision !== revision || protectedDirty) return
    const current = ++fileRead.current
    const text = await file.text().catch(() => '')
    if (current !== fileRead.current) return
    const next = readProtectedFile(text, configId, revision)
    if (next === null) { toast.error(tr('fileRejected')); return }
    onProtectedDraftChange(next)
  }

function exportProjectionDocument({ protectedSnapshot, revision, configId }: NativeTemplateEditorProps, portable = false) {
    if (protectedSnapshot?.revision !== revision) return
    const json = portable ? portableTemplate(protectedSnapshot.document) : protectedFile(configId, revision, protectedSnapshot.document)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    link.download = portable ? 'blazecore-template.json' : 'blazecore-' + configId + '-v' + revision + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }

export function useNativeProjectionFiles(props: NativeTemplateEditorProps, setPending: FileImport['setPending'], protectedDirty: boolean, tr: Translate) {
  const { revision, protectedDraft, protectedSnapshot, canEdit } = props
  const fileInput = useRef<HTMLInputElement>(null)
  const nativeInput = useRef<HTMLInputElement>(null)
  const fileRead = useRef(0)
  useEffect(() => () => { fileRead.current++ }, [revision, protectedDraft, protectedSnapshot, canEdit])
  const context = { props, setPending, fileRead, tr }
  return {
    fileInput, nativeInput,
    importNative: (file: File) => importNativeDocument(context, file),
    importProjection: (file: File) => importProjectionDocument(context, protectedDirty, file),
    exportProjection: (portable = false) => exportProjectionDocument(props, portable),
  }
}

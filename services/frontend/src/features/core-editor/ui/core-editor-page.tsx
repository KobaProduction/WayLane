import type { CoreDocumentIdentity } from '../model/core-document-identity'
import type { BlazeCoreEditorAdapterProps } from '../model/blaze/use-blaze-editor-state'
import SharedDocument from './blaze/blazecore-editor-adapter'
import NumericDocument from './xray/xray-editor-adapter'
import { ConfigurationOptions } from './shell/configuration-options'
import { CoreEditorWorkspace, type CoreEditorWorkspaceProps } from './shell/core-editor-workspace'

type EditorProps = BlazeCoreEditorAdapterProps & { document: CoreDocumentIdentity }

function renderEditor(binding: CoreEditorWorkspaceProps) {
  return <CoreEditorWorkspace {...binding} />
}

export default function CoreEditorPage({ document, renderAssignments }: EditorProps) {
  const editor = document.engine === 'xray'
    ? <NumericDocument documentId={document.documentId}>{renderEditor}</NumericDocument>
    : <SharedDocument documentId={document.documentId} renderAssignments={renderAssignments}>{renderEditor}</SharedDocument>
  return document.documentId === 'new' ? editor : <ConfigurationOptions document={document}>{editor}</ConfigurationOptions>
}

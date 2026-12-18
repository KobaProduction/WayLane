import type { ComponentType } from 'react'
import { Navigate, useParams, useSearchParams } from 'react-router'
import { requestedCoreEngine, resolveCoreDocumentIdentity, type CoreDocumentIdentity } from '../model/core-document-identity'
import BlazeCoreEditorAdapter, { type BlazeCoreEditorAdapterProps } from './blaze/blazecore-editor-adapter'
import XrayEditorAdapter from './xray/xray-editor-adapter'

interface CoreEditorPageProps {
  renderBlazeAssignments?: BlazeCoreEditorAdapterProps['renderAssignments']
}

type RoutedWorkspace = BlazeCoreEditorAdapterProps & { documentId: string }

const editorWorkspaces: Record<CoreDocumentIdentity['engine'], ComponentType<RoutedWorkspace>> = {
  xray: XrayEditorAdapter,
  blazecore: BlazeCoreEditorAdapter,
}

export default function CoreEditorPage({ renderBlazeAssignments }: CoreEditorPageProps) {
  const { coreId } = useParams<{ coreId: string }>()
  const [searchParams] = useSearchParams()
  const document = resolveCoreDocumentIdentity(coreId, requestedCoreEngine(searchParams))
  if (!document) return <Navigate replace to="/nodes/cores" />
  const Workspace = editorWorkspaces[document.engine]
  return <Workspace key={document.key} documentId={document.documentId} renderAssignments={renderBlazeAssignments} />
}

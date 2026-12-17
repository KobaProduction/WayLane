import { Navigate, useParams, useSearchParams } from 'react-router'
import { requestedCoreEngine, resolveCoreDocumentIdentity } from '../model/core-document-identity'
import BlazeCoreEditorAdapter, { type BlazeCoreEditorAdapterProps } from './blaze/blazecore-editor-adapter'
import XrayEditorAdapter from './xray/xray-editor-adapter'

interface CoreEditorPageProps {
  renderBlazeAssignments?: BlazeCoreEditorAdapterProps['renderAssignments']
}

export default function CoreEditorPage({ renderBlazeAssignments }: CoreEditorPageProps) {
  const { coreId } = useParams<{ coreId: string }>()
  const [searchParams] = useSearchParams()
  const document = resolveCoreDocumentIdentity(coreId, requestedCoreEngine(searchParams))
  if (!document) return <Navigate replace to="/nodes/cores" />
  if (document.engine === 'blazecore') {
    return <BlazeCoreEditorAdapter key={document.key} renderAssignments={renderBlazeAssignments} />
  }
  return <XrayEditorAdapter key={document.key} />
}

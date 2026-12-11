import CoreEditorPage from '@/features/core-editor/routes/core-editor-page'
import BlazeCoreDocumentPage from '@/features/core-editor/routes/blazecore-document-page'
import { isSavedBlazeCoreId } from '@/features/nodes/components/cores/blazecore-catalog-utils'
import { useParams } from 'react-router'

export default function CoresCoreEditorRoute() {
  const { coreId } = useParams()
  if (isSavedBlazeCoreId(coreId)) return <BlazeCoreDocumentPage key={coreId} />
  return <CoreEditorPage key={coreId} />
}

import { Navigate, useParams, useSearchParams } from 'react-router'
import { coreConfigurationListUrl, isArchivedCoreHint } from '@/entities/core-config'
import { CoreEditorPage, requestedCoreEngine, resolveCoreDocumentIdentity } from '@/features/core-editor'
import { CoreAssignmentPanel } from '@/widgets/core-assignment-panel'

export default function CoreEditorRoute() {
  const { coreId } = useParams()
  const [params] = useSearchParams()
  const hint = requestedCoreEngine(params)
  if (isArchivedCoreHint(hint)) return <Navigate replace to={coreConfigurationListUrl('legacy')} />
  const document = resolveCoreDocumentIdentity(coreId, hint)
  if (!document) return <Navigate replace to={coreConfigurationListUrl()} />
  return <CoreEditorPage key={document.key} document={document} renderAssignments={props => <CoreAssignmentPanel {...props} />} />
}

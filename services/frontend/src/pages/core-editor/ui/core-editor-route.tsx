import CoreEditorPage from '@/features/core-editor'
import { CoreAssignmentPanel } from '@/widgets/core-assignment-panel'

export default function CoreEditorRoute() {
  return <CoreEditorPage renderBlazeAssignments={props => <CoreAssignmentPanel {...props} />} />
}

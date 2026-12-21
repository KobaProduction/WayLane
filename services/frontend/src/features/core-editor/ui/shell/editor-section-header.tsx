import PageHeader from '@/shared/ui/page-header'
import type { CoreEditorSectionDefinition } from '../../lib/core-editor-adapters'

const descriptions: Partial<Record<CoreEditorSectionDefinition['id'], string>> = {
  inbounds: 'coreEditor.blaze.inboundsHint',
  outbounds: 'coreEditor.blaze.outboundsHint',
  routing: 'coreEditor.blaze.routingHint',
  assignments: 'coreEditor.blaze.assignmentsHint',
}

export function EditorSectionHeader({ section }: { section: CoreEditorSectionDefinition }) {
  const { id, labelKey } = section
  return <PageHeader tutorialUrl={false} title={labelKey} description={descriptions[id] ?? 'coreEditor.sectionDesc.' + id}
    className="flex-wrap gap-x-3 gap-y-2 py-2 sm:gap-3 sm:py-3" />
}
